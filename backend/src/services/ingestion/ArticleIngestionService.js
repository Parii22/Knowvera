import crypto from 'node:crypto';
import { ConflictError, NotFoundError, ValidationError } from '../../utils/errors.js';
import { parseStrictIsoDate, parseUploadedDataset, toCsv } from './CsvJsonParser.js';

const REQUIRED_ARTICLE_COLUMNS = ['article_id', 'title', 'content', 'category', 'last_updated', 'status'];
const ALLOWED_STATUSES = new Set(['published', 'draft', 'archived']);

export class ArticleIngestionService {
  constructor({ db, auditService }) {
    this.db = db;
    this.audit = auditService;
  }

  getTemplateCsv() {
    const sampleRows = [
      {
        article_id: 'KB-101',
        title: 'Resetting Two-Factor Authentication',
        content:
          'Users locked out of 2FA can verify identity using backup recovery codes from Security Settings.',
        category: 'Authentication',
        article_url: 'https://help.example.com/articles/reset-2fa',
        last_updated: '2026-10-15T00:00:00Z',
        status: 'published',
        owner: 'security-docs@example.com',
      },
    ];
    return toCsv(sampleRows, [
      'article_id',
      'title',
      'content',
      'category',
      'article_url',
      'last_updated',
      'status',
      'owner',
    ]);
  }

  validateAndPrepare({ workspaceId, buffer, filename, mimetype }) {
    const { sourceType, headers, rows } = parseUploadedDataset({ buffer, filename, mimetype });

    const lowerHeaders = new Set(headers.map((h) => String(h).trim().toLowerCase()));
    const missingColumns = REQUIRED_ARTICLE_COLUMNS.filter((col) => !lowerHeaders.has(col));
    if (missingColumns.length > 0) {
      throw new ValidationError(
        `Missing required article columns: ${missingColumns.join(', ')}`,
        { missingColumns, requiredColumns: REQUIRED_ARTICLE_COLUMNS }
      );
    }

    const existingRows = this.db.all(
      'SELECT external_article_id FROM knowledge_articles WHERE workspace_id = ?',
      [workspaceId]
    );
    const existingIds = new Set(existingRows.map((r) => r.external_article_id));
    const seenInFile = new Set();

    const validRows = [];
    const rejectedRows = [];

    rows.forEach((rawRow, idx) => {
      const rowNumber = idx + 1;
      const obj = {};
      for (const [k, v] of Object.entries(rawRow || {})) {
        obj[String(k).trim().toLowerCase()] = v;
      }

      const articleId = String(obj.article_id ?? '').trim();
      const title = String(obj.title ?? '').trim();
      const content = String(obj.content ?? '').trim();
      const category = String(obj.category ?? '').trim();
      const status = String(obj.status ?? '').trim().toLowerCase();
      const rawUpdated = String(obj.last_updated ?? '').trim();
      const articleUrl = obj.article_url ? String(obj.article_url).trim() : null;
      const owner = obj.owner ? String(obj.owner).trim() : null;

      const reject = (reason) => {
        rejectedRows.push({
          row_number: rowNumber,
          article_id: articleId,
          title,
          last_updated: rawUpdated,
          status,
          reason,
        });
      };

      if (!articleId) return reject('Missing article_id');
      if (seenInFile.has(articleId)) return reject('Duplicate article_id within uploaded file');
      seenInFile.add(articleId);
      if (existingIds.has(articleId)) return reject('Duplicate article_id already exists in workspace');
      if (!title) return reject('Empty title');
      if (!content) return reject('Empty content');
      if (!category) return reject('Missing category');
      if (!ALLOWED_STATUSES.has(status)) {
        return reject('Invalid status (must be published, draft, or archived)');
      }
      const parsedDate = parseStrictIsoDate(rawUpdated);
      if (!parsedDate) return reject('Malformed last_updated date');

      validRows.push({
        externalArticleId: articleId,
        title,
        content,
        category,
        articleUrl,
        lastUpdated: parsedDate,
        status,
        owner,
      });
    });

    return {
      sourceType,
      totalRows: rows.length,
      validCount: validRows.length,
      rejectedCount: rejectedRows.length,
      validRows,
      rejectedRows,
    };
  }

  commitImport({ workspaceId, userId, buffer, filename, mimetype, isDemo = false }) {
    const result = this.validateAndPrepare({ workspaceId, buffer, filename, mimetype });
    const importId = crypto.randomUUID();

    this.db.transaction(() => {
      this.db.run(
        `INSERT INTO article_imports (
          id, workspace_id, source_type, filename, total_rows, valid_rows,
          rejected_rows, rejected_rows_report, is_demo, imported_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          importId,
          workspaceId,
          result.sourceType,
          filename || `articles.${result.sourceType}`,
          result.totalRows,
          result.validCount,
          result.rejectedCount,
          JSON.stringify(result.rejectedRows),
          isDemo ? 1 : 0,
          userId,
        ]
      );

      for (const row of result.validRows) {
        this.db.run(
          `INSERT INTO knowledge_articles (
            id, workspace_id, import_id, external_article_id, title, content,
            category, article_url, last_updated, status, owner, version_number, change_history, is_demo
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, '[]', ?)`,
          [
            crypto.randomUUID(),
            workspaceId,
            importId,
            row.externalArticleId,
            row.title,
            row.content,
            row.category,
            row.articleUrl,
            row.lastUpdated,
            row.status,
            row.owner,
            isDemo ? 1 : 0,
          ]
        );
      }

      this.audit.log({
        workspaceId,
        actorId: userId,
        action: 'articles.imported',
        entityType: 'article_import',
        entityId: importId,
        metadata: {
          filename,
          totalRows: result.totalRows,
          validCount: result.validCount,
          rejectedCount: result.rejectedCount,
          isDemo: Boolean(isDemo),
        },
      });
    });

    return {
      importId,
      sourceType: result.sourceType,
      totalRows: result.totalRows,
      validCount: result.validCount,
      rejectedCount: result.rejectedCount,
      rejectedRows: result.rejectedRows,
    };
  }

  createManualArticle({ workspaceId, userId, data }) {
    const externalArticleId = String(data.article_id || '').trim();
    const title = String(data.title || '').trim();
    const content = String(data.content || '').trim();
    const category = String(data.category || '').trim();
    const status = String(data.status || 'draft').trim().toLowerCase();
    const lastUpdated = data.last_updated
      ? parseStrictIsoDate(data.last_updated)
      : new Date().toISOString();

    if (!externalArticleId || !title || !content || !category) {
      throw new ValidationError('article_id, title, content, and category are required.');
    }
    if (!ALLOWED_STATUSES.has(status)) {
      throw new ValidationError('status must be published, draft, or archived.');
    }
    if (!lastUpdated) {
      throw new ValidationError('Invalid last_updated date.');
    }

    const exists = this.db.get(
      'SELECT id FROM knowledge_articles WHERE workspace_id = ? AND external_article_id = ?',
      [workspaceId, externalArticleId]
    );
    if (exists) {
      throw new ConflictError(`Article with article_id "${externalArticleId}" already exists.`);
    }

    const id = crypto.randomUUID();
    this.db.run(
      `INSERT INTO knowledge_articles (
        id, workspace_id, external_article_id, title, content, category,
        article_url, last_updated, status, owner, version_number, change_history, is_demo
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, '[]', 0)`,
      [
        id,
        workspaceId,
        externalArticleId,
        title,
        content,
        category,
        data.article_url ? String(data.article_url).trim() : null,
        lastUpdated,
        status,
        data.owner ? String(data.owner).trim() : null,
      ]
    );

    this.audit.log({
      workspaceId,
      actorId: userId,
      action: 'article.created',
      entityType: 'knowledge_article',
      entityId: id,
      metadata: { externalArticleId, title, status },
    });

    return this.getArticle({ workspaceId, id });
  }

  updateArticle({ workspaceId, userId, id, patch }) {
    const current = this.db.get(
      'SELECT * FROM knowledge_articles WHERE id = ? AND workspace_id = ?',
      [id, workspaceId]
    );
    if (!current) throw new NotFoundError('Knowledge article not found.');

    const nextTitle = patch.title !== undefined ? String(patch.title).trim() : current.title;
    const nextContent = patch.content !== undefined ? String(patch.content).trim() : current.content;
    const nextCategory =
      patch.category !== undefined ? String(patch.category).trim() : current.category;
    const nextStatus =
      patch.status !== undefined ? String(patch.status).trim().toLowerCase() : current.status;
    const nextUrl =
      patch.article_url !== undefined
        ? patch.article_url
          ? String(patch.article_url).trim()
          : null
        : current.article_url;
    const nextOwner =
      patch.owner !== undefined ? (patch.owner ? String(patch.owner).trim() : null) : current.owner;

    if (!nextTitle || !nextContent || !nextCategory) {
      throw new ValidationError('title, content, and category cannot be empty.');
    }
    if (!ALLOWED_STATUSES.has(nextStatus)) {
      throw new ValidationError('status must be published, draft, or archived.');
    }

    const history = JSON.parse(current.change_history || '[]');
    history.push({
      version: current.version_number,
      title: current.title,
      content: current.content,
      category: current.category,
      status: current.status,
      last_updated: current.last_updated,
      changed_at: new Date().toISOString(),
      changed_by: userId,
    });

    const nextVersion = current.version_number + 1;
    const nextUpdatedAt = new Date().toISOString();

    this.db.run(
      `UPDATE knowledge_articles
       SET title = ?, content = ?, category = ?, status = ?, article_url = ?, owner = ?,
           last_updated = ?, version_number = ?, change_history = ?, updated_at = datetime('now')
       WHERE id = ? AND workspace_id = ?`,
      [
        nextTitle,
        nextContent,
        nextCategory,
        nextStatus,
        nextUrl,
        nextOwner,
        nextUpdatedAt,
        nextVersion,
        JSON.stringify(history),
        id,
        workspaceId,
      ]
    );

    this.audit.log({
      workspaceId,
      actorId: userId,
      action: 'article.updated',
      entityType: 'knowledge_article',
      entityId: id,
      metadata: { version: nextVersion, status: nextStatus },
    });

    return this.getArticle({ workspaceId, id });
  }

  deleteArticle({ workspaceId, userId, id }) {
    const existing = this.getArticle({ workspaceId, id });
    this.db.run('DELETE FROM knowledge_articles WHERE id = ? AND workspace_id = ?', [
      id,
      workspaceId,
    ]);
    this.audit.log({
      workspaceId,
      actorId: userId,
      action: 'article.deleted',
      entityType: 'knowledge_article',
      entityId: id,
      metadata: { externalArticleId: existing.external_article_id, title: existing.title },
    });
    return { deleted: true, id };
  }

  getArticle({ workspaceId, id }) {
    const row = this.db.get(
      'SELECT * FROM knowledge_articles WHERE id = ? AND workspace_id = ?',
      [id, workspaceId]
    );
    if (!row) throw new NotFoundError('Knowledge article not found.');
    return {
      ...row,
      is_demo: Boolean(row.is_demo),
      change_history: JSON.parse(row.change_history || '[]'),
    };
  }

  listArticles({ workspaceId, search = '', status = '', category = '', page = 1, pageSize = 25 }) {
    const limit = Math.min(Math.max(Number(pageSize) || 25, 1), 100);
    const offset = (Math.max(Number(page) || 1, 1) - 1) * limit;

    const clauses = ['workspace_id = ?'];
    const params = [workspaceId];

    if (search.trim()) {
      clauses.push('(external_article_id LIKE ? OR title LIKE ? OR content LIKE ?)');
      const pat = `%${search.trim()}%`;
      params.push(pat, pat, pat);
    }
    if (status.trim()) {
      clauses.push('status = ?');
      params.push(status.trim());
    }
    if (category.trim()) {
      clauses.push('category = ?');
      params.push(category.trim());
    }

    const where = clauses.join(' AND ');
    const countRow = this.db.get(
      `SELECT COUNT(*) AS total FROM knowledge_articles WHERE ${where}`,
      params
    );
    const items = this.db.all(
      `SELECT * FROM knowledge_articles WHERE ${where} ORDER BY last_updated DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    return {
      total: countRow?.total || 0,
      page: Math.max(Number(page) || 1, 1),
      pageSize: limit,
      items: items.map((item) => ({
        ...item,
        is_demo: Boolean(item.is_demo),
        change_history: JSON.parse(item.change_history || '[]'),
      })),
    };
  }

  listImports(workspaceId) {
    const rows = this.db.all(
      `SELECT ai.*, p.email AS imported_by_email
       FROM article_imports ai
       LEFT JOIN profiles p ON p.id = ai.imported_by
       WHERE ai.workspace_id = ?
       ORDER BY ai.created_at DESC`,
      [workspaceId]
    );
    return rows.map((r) => ({
      ...r,
      is_demo: Boolean(r.is_demo),
      rejected_rows_report: JSON.parse(r.rejected_rows_report || '[]'),
    }));
  }

  getRejectedCsv({ workspaceId, importId }) {
    const row = this.db.get(
      'SELECT id, rejected_rows_report FROM article_imports WHERE id = ? AND workspace_id = ?',
      [importId, workspaceId]
    );
    if (!row) throw new NotFoundError('Article import record not found.');
    const rejected = JSON.parse(row.rejected_rows_report || '[]');
    return toCsv(rejected, ['row_number', 'article_id', 'title', 'last_updated', 'status', 'reason']);
  }
}
