import crypto from 'node:crypto';
import { ValidationError, NotFoundError } from '../../utils/errors.js';
import { normalizeSubject, redactPii } from '../privacy/PiiRedactor.js';
import { parseStrictIsoDate, parseUploadedDataset, toCsv } from './CsvJsonParser.js';

const REQUIRED_TICKET_COLUMNS = ['ticket_id', 'subject', 'created_at'];
const DISALLOWED_BODY_COLUMNS = ['body', 'description', 'conversation', 'messages', 'transcript', 'full_text'];

const PRIVACY_DISCLAIMER =
  'Automated PII redaction detects common patterns (emails, phones, SSNs, cards, IPs) but cannot guarantee 100% anonymization. Review the redacted preview before running external AI analysis.';

export class TicketIngestionService {
  constructor({ db, auditService }) {
    this.db = db;
    this.audit = auditService;
  }

  getTemplateCsv() {
    const sampleRows = [
      {
        ticket_id: 'TKT-1001',
        subject: 'Cannot reset password when 2FA authenticator code expires',
        category: 'Authentication',
        created_at: '2026-11-01T10:15:00Z',
        status: 'open',
        priority: 'high',
      },
      {
        ticket_id: 'TKT-1002',
        subject: 'How do I download my VAT invoice for annual subscription',
        category: 'Billing',
        created_at: '2026-11-02T14:30:00Z',
        status: 'closed',
        priority: 'medium',
      },
    ];
    return toCsv(sampleRows, ['ticket_id', 'subject', 'category', 'created_at', 'status', 'priority']);
  }

  validateAndPrepare({
    workspaceId,
    buffer,
    filename,
    mimetype,
    rejectSensitiveRows = false,
    excludedTicketIds = [],
  }) {
    const { sourceType, headers, rows } = parseUploadedDataset({ buffer, filename, mimetype });

    const lowerHeaders = new Set(headers.map((h) => String(h).trim().toLowerCase()));
    const missingColumns = REQUIRED_TICKET_COLUMNS.filter((col) => !lowerHeaders.has(col));
    if (missingColumns.length > 0) {
      throw new ValidationError(
        `Missing required ticket columns: ${missingColumns.join(', ')}`,
        { missingColumns, requiredColumns: REQUIRED_TICKET_COLUMNS }
      );
    }

    const strippedBodyColumns = headers.filter((h) =>
      DISALLOWED_BODY_COLUMNS.includes(String(h).trim().toLowerCase())
    );

    const existingRows = this.db.all(
      'SELECT external_ticket_id FROM support_tickets WHERE workspace_id = ?',
      [workspaceId]
    );
    const existingIds = new Set(existingRows.map((r) => r.external_ticket_id));
    const seenInFile = new Set();
    const excludedSet = new Set((excludedTicketIds || []).map((id) => String(id).trim()));

    const validRows = [];
    const rejectedRows = [];
    let piiRedactedCount = 0;
    const piiTypeCounts = {};

    rows.forEach((rawRow, idx) => {
      const rowNumber = idx + 1;
      const normalizedObj = {};
      for (const [k, v] of Object.entries(rawRow || {})) {
        const cleanKey = String(k).trim().toLowerCase();
        if (!DISALLOWED_BODY_COLUMNS.includes(cleanKey)) {
          normalizedObj[cleanKey] = v;
        }
      }

      const ticketId = String(normalizedObj.ticket_id ?? '').trim();
      const rawSubject = String(normalizedObj.subject ?? '').trim();
      const rawDate = String(normalizedObj.created_at ?? '').trim();

      const reject = (reason, extra = {}) => {
        rejectedRows.push({
          row_number: rowNumber,
          ticket_id: ticketId,
          subject_preview: extra.safeSubject ?? '[EXCLUDED_FOR_PRIVACY]',
          created_at: rawDate,
          reason,
        });
      };

      if (!ticketId) {
        reject('Missing ticket_id', { safeSubject: redactPii(rawSubject).redactedText });
        return;
      }

      if (seenInFile.has(ticketId)) {
        reject('Duplicate ticket_id within uploaded file', {
          safeSubject: redactPii(rawSubject).redactedText,
        });
        return;
      }
      seenInFile.add(ticketId);

      if (existingIds.has(ticketId)) {
        reject('Duplicate ticket_id already exists in workspace', {
          safeSubject: redactPii(rawSubject).redactedText,
        });
        return;
      }

      if (!rawSubject) {
        reject('Empty subject', { safeSubject: '' });
        return;
      }

      const parsedDate = parseStrictIsoDate(rawDate);
      if (!parsedDate) {
        reject('Malformed created_at date', { safeSubject: redactPii(rawSubject).redactedText });
        return;
      }

      if (excludedSet.has(ticketId)) {
        reject('Manually excluded by user during privacy preview');
        return;
      }

      const { redactedText, piiFlags, hasPii } = redactPii(rawSubject);
      if (hasPii) {
        piiRedactedCount += 1;
        for (const flag of piiFlags) {
          piiTypeCounts[flag] = (piiTypeCounts[flag] || 0) + 1;
        }
        if (rejectSensitiveRows) {
          reject(`Sensitive PII detected (${piiFlags.join(', ')}) and rejected by policy`);
          return;
        }
      }

      const subjectNormalized = normalizeSubject(redactedText);
      if (!subjectNormalized) {
        reject('Subject contains no analyzable text after redaction');
        return;
      }

      validRows.push({
        externalTicketId: ticketId,
        subjectRedacted: redactedText,
        subjectNormalized,
        piiFlags,
        hasPii,
        category: normalizedObj.category ? String(normalizedObj.category).trim() : null,
        status: normalizedObj.status ? String(normalizedObj.status).trim() : null,
        priority: normalizedObj.priority ? String(normalizedObj.priority).trim() : null,
        ticketCreatedAt: parsedDate,
      });
    });

    const privacySummary = {
      piiRedactedCount,
      piiTypeCounts,
      strippedBodyColumns,
      rejectSensitiveRows: Boolean(rejectSensitiveRows),
      disclaimer: PRIVACY_DISCLAIMER,
      checkedAt: new Date().toISOString(),
    };

    return {
      sourceType,
      totalRows: rows.length,
      validCount: validRows.length,
      rejectedCount: rejectedRows.length,
      piiRedactedCount,
      strippedBodyColumns,
      privacyDisclaimer: PRIVACY_DISCLAIMER,
      privacySummary,
      validRows,
      rejectedRows,
    };
  }

  commitImport({
    workspaceId,
    userId,
    buffer,
    filename,
    mimetype,
    rejectSensitiveRows = false,
    excludedTicketIds = [],
    isDemo = false,
  }) {
    const result = this.validateAndPrepare({
      workspaceId,
      buffer,
      filename,
      mimetype,
      rejectSensitiveRows,
      excludedTicketIds,
    });

    const importId = crypto.randomUUID();
    this.db.transaction(() => {
      this.db.run(
        `INSERT INTO ticket_imports (
          id, workspace_id, source_type, filename, total_rows, valid_rows, rejected_rows,
          pii_redacted_count, privacy_summary, rejected_rows_report, is_demo, imported_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          importId,
          workspaceId,
          result.sourceType,
          filename || `import.${result.sourceType}`,
          result.totalRows,
          result.validCount,
          result.rejectedCount,
          result.piiRedactedCount,
          JSON.stringify(result.privacySummary),
          JSON.stringify(result.rejectedRows),
          isDemo ? 1 : 0,
          userId,
        ]
      );

      for (const row of result.validRows) {
        this.db.run(
          `INSERT INTO support_tickets (
            id, workspace_id, import_id, external_ticket_id, subject_redacted,
            subject_normalized, pii_flags, category, status, priority, ticket_created_at, is_demo
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            crypto.randomUUID(),
            workspaceId,
            importId,
            row.externalTicketId,
            row.subjectRedacted,
            row.subjectNormalized,
            JSON.stringify(row.piiFlags),
            row.category,
            row.status,
            row.priority,
            row.ticketCreatedAt,
            isDemo ? 1 : 0,
          ]
        );
      }

      this.audit.log({
        workspaceId,
        actorId: userId,
        action: 'tickets.imported',
        entityType: 'ticket_import',
        entityId: importId,
        metadata: {
          filename,
          totalRows: result.totalRows,
          validCount: result.validCount,
          rejectedCount: result.rejectedCount,
          piiRedactedCount: result.piiRedactedCount,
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
      piiRedactedCount: result.piiRedactedCount,
      privacySummary: result.privacySummary,
      rejectedRows: result.rejectedRows,
    };
  }

  listImports(workspaceId) {
    const rows = this.db.all(
      `SELECT ti.*, p.email AS imported_by_email
       FROM ticket_imports ti
       LEFT JOIN profiles p ON p.id = ti.imported_by
       WHERE ti.workspace_id = ?
       ORDER BY ti.created_at DESC`,
      [workspaceId]
    );
    return rows.map((r) => ({
      ...r,
      is_demo: Boolean(r.is_demo),
      privacy_summary: JSON.parse(r.privacy_summary || '{}'),
      rejected_rows_report: JSON.parse(r.rejected_rows_report || '[]'),
    }));
  }

  getRejectedCsv({ workspaceId, importId }) {
    const row = this.db.get(
      'SELECT id, filename, rejected_rows_report FROM ticket_imports WHERE id = ? AND workspace_id = ?',
      [importId, workspaceId]
    );
    if (!row) throw new NotFoundError('Ticket import record not found.');
    const rejected = JSON.parse(row.rejected_rows_report || '[]');
    return toCsv(rejected, ['row_number', 'ticket_id', 'subject_preview', 'created_at', 'reason']);
  }

  listTickets({ workspaceId, search = '', category = '', page = 1, pageSize = 25 }) {
    const limit = Math.min(Math.max(Number(pageSize) || 25, 1), 100);
    const offset = (Math.max(Number(page) || 1, 1) - 1) * limit;

    const clauses = ['workspace_id = ?'];
    const params = [workspaceId];

    if (search.trim()) {
      clauses.push('(external_ticket_id LIKE ? OR subject_redacted LIKE ?)');
      const pat = `%${search.trim()}%`;
      params.push(pat, pat);
    }
    if (category.trim()) {
      clauses.push('category = ?');
      params.push(category.trim());
    }

    const where = clauses.join(' AND ');
    const countRow = this.db.get(`SELECT COUNT(*) AS total FROM support_tickets WHERE ${where}`, params);
    const items = this.db.all(
      `SELECT id, workspace_id, import_id, external_ticket_id, subject_redacted,
              subject_normalized, pii_flags, category, status, priority, ticket_created_at, is_demo, created_at
       FROM support_tickets
       WHERE ${where}
       ORDER BY ticket_created_at DESC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    return {
      total: countRow?.total || 0,
      page: Math.max(Number(page) || 1, 1),
      pageSize: limit,
      items: items.map((item) => ({
        ...item,
        is_demo: Boolean(item.is_demo),
        pii_flags: JSON.parse(item.pii_flags || '[]'),
      })),
    };
  }
}
