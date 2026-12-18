import crypto from 'node:crypto';
import { NotFoundError, ValidationError } from '../../utils/errors.js';

export class BriefService {
  constructor({ db, aiRunner, auditService }) {
    this.db = db;
    this.aiRunner = aiRunner;
    this.audit = auditService;
  }

  async generateBrief({ workspaceId, userId, knowledgeGapId }) {
    const gap = this.db.get(
      'SELECT * FROM knowledge_gaps WHERE id = ? AND workspace_id = ?',
      [knowledgeGapId, workspaceId]
    );
    if (!gap) throw new NotFoundError('Knowledge gap not found.');

    const cluster = gap.cluster_id
      ? this.db.get('SELECT * FROM topic_clusters WHERE id = ? AND workspace_id = ?', [
          gap.cluster_id,
          workspaceId,
        ])
      : null;

    const evidence = JSON.parse(gap.evidence || '{}');

    // Load matched / related articles for grounding
    let relatedArticles = [];
    if (cluster) {
      relatedArticles = this.db.all(
        `SELECT ka.id, ka.external_article_id, ka.title, ka.content, ka.category, ka.owner, ka.last_updated
         FROM article_mappings am
         INNER JOIN knowledge_articles ka ON ka.id = am.article_id
         WHERE am.cluster_id = ? AND am.workspace_id = ?
         ORDER BY am.similarity_score DESC`,
        [cluster.id, workspaceId]
      );
    } else if (gap.article_id) {
      const single = this.db.get(
        `SELECT id, external_article_id, title, content, category, owner, last_updated
         FROM knowledge_articles WHERE id = ? AND workspace_id = ?`,
        [gap.article_id, workspaceId]
      );
      if (single) relatedArticles = [single];
    }

    const topicPayload = cluster
      ? {
          topic_name: cluster.topic_name,
          topic_description: cluster.topic_description,
          representative_questions: JSON.parse(cluster.representative_questions || '[]'),
          relevant_keywords: JSON.parse(cluster.relevant_keywords || '[]'),
          ticket_frequency: cluster.ticket_frequency,
        }
      : {
          topic_name: relatedArticles[0]?.title || 'Article Maintenance Update',
          topic_description: gap.priority_reason,
          representative_questions: [gap.recommended_action],
          relevant_keywords: [],
          ticket_frequency: 0,
        };

    const payload = {
      gap: {
        gap_type: gap.gap_type,
        coverage_status: gap.coverage_status,
        maintenance_category: gap.maintenance_category,
        priority_score: gap.priority_score,
        missing_information: evidence.missing_information || [],
      },
      topic: topicPayload,
      related_articles: relatedArticles.map((a) => ({
        article_id: a.external_article_id,
        title: a.title,
        category: a.category,
        owner: a.owner,
        content_excerpt: String(a.content || '').slice(0, 600),
      })),
    };

    const { data, promptVersion } = await this.aiRunner.runPrompt({
      workspaceId,
      promptKey: 'article_brief',
      payload,
      stageName: 'article_brief_generation',
    });

    // Enforce update_existing for partial coverage when a target article exists
    const targetArticleId = gap.article_id || relatedArticles[0]?.id || null;
    const enforcedBriefType =
      gap.coverage_status === 'PARTIALLY_COVERED' && targetArticleId
        ? 'update_existing'
        : data.brief_type;

    const briefId = crypto.randomUUID();
    this.db.run(
      `INSERT INTO article_briefs (
        id, workspace_id, knowledge_gap_id, target_article_id, brief_type, title,
        problem_statement, target_intent, example_questions, outline, headings,
        missing_information, related_articles, ticket_evidence, keywords, content_owner,
        status, prompt_version
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?)`,
      [
        briefId,
        workspaceId,
        knowledgeGapId,
        targetArticleId,
        enforcedBriefType,
        data.title,
        data.problem_statement,
        data.target_intent,
        JSON.stringify(data.example_questions),
        JSON.stringify(data.outline),
        JSON.stringify(data.headings),
        JSON.stringify(data.missing_information),
        JSON.stringify(data.related_articles),
        JSON.stringify(data.ticket_evidence),
        JSON.stringify(data.keywords),
        data.content_owner || 'NEEDS_HUMAN_INPUT',
        promptVersion,
      ]
    );

    this.audit.log({
      workspaceId,
      actorId: userId,
      action: 'brief.generated',
      entityType: 'article_brief',
      entityId: briefId,
      metadata: { knowledgeGapId, briefType: enforcedBriefType, promptVersion },
    });

    return this.getBrief({ workspaceId, briefId });
  }

  listBriefs({ workspaceId, status = '' }) {
    const clauses = ['ab.workspace_id = ?'];
    const params = [workspaceId];
    if (status) {
      clauses.push('ab.status = ?');
      params.push(status);
    }

    const rows = this.db.all(
      `SELECT ab.*, kg.priority_score, kg.coverage_status, kg.review_status AS gap_review_status
       FROM article_briefs ab
       LEFT JOIN knowledge_gaps kg ON kg.id = ab.knowledge_gap_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY ab.updated_at DESC`,
      params
    );

    return rows.map((r) => this._formatBrief(r));
  }

  getBrief({ workspaceId, briefId }) {
    const row = this.db.get(
      `SELECT ab.*, kg.priority_score, kg.coverage_status, kg.review_status AS gap_review_status,
              kg.cluster_id
       FROM article_briefs ab
       LEFT JOIN knowledge_gaps kg ON kg.id = ab.knowledge_gap_id
       WHERE ab.id = ? AND ab.workspace_id = ?`,
      [briefId, workspaceId]
    );
    if (!row) throw new NotFoundError('Article brief not found.');
    return this._formatBrief(row);
  }

  updateBrief({ workspaceId, userId, briefId, patch }) {
    const current = this.getBrief({ workspaceId, briefId });

    const title = patch.title !== undefined ? String(patch.title).trim() : current.title;
    const problemStatement =
      patch.problem_statement !== undefined
        ? String(patch.problem_statement).trim()
        : current.problem_statement;
    const targetIntent =
      patch.target_intent !== undefined
        ? String(patch.target_intent).trim()
        : current.target_intent;
    const contentOwner =
      patch.content_owner !== undefined
        ? String(patch.content_owner).trim()
        : current.content_owner;

    if (!title || !problemStatement || !targetIntent) {
      throw new ValidationError('title, problem_statement, and target_intent cannot be empty.');
    }

    const headings = Array.isArray(patch.headings) ? patch.headings : current.headings;
    const outline = Array.isArray(patch.outline) ? patch.outline : current.outline;
    const missingInfo = Array.isArray(patch.missing_information)
      ? patch.missing_information
      : current.missing_information;
    const keywords = Array.isArray(patch.keywords) ? patch.keywords : current.keywords;

    this.db.run(
      `UPDATE article_briefs
       SET title = ?, problem_statement = ?, target_intent = ?, headings = ?, outline = ?,
           missing_information = ?, keywords = ?, content_owner = ?, updated_at = datetime('now')
       WHERE id = ? AND workspace_id = ?`,
      [
        title,
        problemStatement,
        targetIntent,
        JSON.stringify(headings),
        JSON.stringify(outline),
        JSON.stringify(missingInfo),
        JSON.stringify(keywords),
        contentOwner,
        briefId,
        workspaceId,
      ]
    );

    this.audit.log({
      workspaceId,
      actorId: userId,
      action: 'brief.edited',
      entityType: 'article_brief',
      entityId: briefId,
    });

    return this.getBrief({ workspaceId, briefId });
  }

  decideBrief({ workspaceId, userId, briefId, decision }) {
    if (!['approved', 'rejected'].includes(decision)) {
      throw new ValidationError('Brief decision must be approved or rejected.');
    }
    this.getBrief({ workspaceId, briefId });
    this.db.run(
      `UPDATE article_briefs
       SET status = ?, approved_by = ?, approved_at = datetime('now'), updated_at = datetime('now')
       WHERE id = ? AND workspace_id = ?`,
      [decision, userId, briefId, workspaceId]
    );
    this.audit.log({
      workspaceId,
      actorId: userId,
      action: `brief.${decision}`,
      entityType: 'article_brief',
      entityId: briefId,
    });
    return this.getBrief({ workspaceId, briefId });
  }

  exportBriefMarkdown({ workspaceId, briefId }) {
    const b = this.getBrief({ workspaceId, briefId });
    return [
      `# ${b.title}`,
      '',
      `- **Brief Type:** ${b.brief_type}`,
      `- **Status:** ${b.status}`,
      `- **Content Owner:** ${b.content_owner}`,
      `- **Prompt Version:** ${b.prompt_version || 'N/A'}`,
      '',
      '## Problem Statement',
      b.problem_statement,
      '',
      '## Target Customer Intent',
      b.target_intent,
      '',
      '## Example Customer Questions',
      ...b.example_questions.map((q) => `- ${q}`),
      '',
      '## Recommended Outline',
      ...b.outline.map((o) => `### ${o.heading}\n${o.notes}`),
      '',
      '## Missing Information to Supply',
      ...(b.missing_information.length > 0
        ? b.missing_information.map((m) => `- ${m}`)
        : ['- None']),
      '',
      '## Ticket Evidence',
      ...b.ticket_evidence.map((e) => `- ${e}`),
    ].join('\n');
  }

  _formatBrief(row) {
    return {
      ...row,
      example_questions: JSON.parse(row.example_questions || '[]'),
      outline: JSON.parse(row.outline || '[]'),
      headings: JSON.parse(row.headings || '[]'),
      missing_information: JSON.parse(row.missing_information || '[]'),
      related_articles: JSON.parse(row.related_articles || '[]'),
      ticket_evidence: JSON.parse(row.ticket_evidence || '[]'),
      keywords: JSON.parse(row.keywords || '[]'),
    };
  }
}
