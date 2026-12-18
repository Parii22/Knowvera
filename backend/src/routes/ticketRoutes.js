import { Router } from 'express';
import multer from 'multer';
import { ValidationError } from '../utils/errors.js';

function extractUploadPayload(req) {
  if (req.file) {
    return {
      buffer: req.file.buffer,
      filename: req.file.originalname,
      mimetype: req.file.mimetype,
    };
  }
  if (req.body?.records && Array.isArray(req.body.records)) {
    return {
      buffer: Buffer.from(JSON.stringify(req.body.records), 'utf8'),
      filename: req.body.filename || 'upload.json',
      mimetype: 'application/json',
    };
  }
  if (typeof req.body?.content === 'string') {
    return {
      buffer: Buffer.from(req.body.content, 'utf8'),
      filename: req.body.filename || 'upload.csv',
      mimetype: req.body.mimetype || 'text/csv',
    };
  }
  throw new ValidationError('Provide a CSV/JSON file upload or records array.');
}

function parseBooleanFlag(val) {
  return val === true || val === 'true' || val === '1';
}

function parseStringArray(val) {
  if (Array.isArray(val)) return val;
  if (typeof val === 'string' && val.trim()) {
    try {
      const parsed = JSON.parse(val);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return val.split(',').map((s) => s.trim()).filter(Boolean);
    }
  }
  return [];
}

export function createTicketRouter({ ticketService, requireAuth, requireWorkspace, maxUploadFileBytes }) {
  const router = Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxUploadFileBytes },
  });

  router.use(requireAuth);

  router.get('/template', (_req, res) => {
    const csv = ticketService.getTemplateCsv();
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="support_tickets_template.csv"');
    res.send(csv);
  });

  router.post('/preview', requireWorkspace(), upload.single('file'), (req, res, next) => {
    try {
      const payload = extractUploadPayload(req);
      const rejectSensitiveRows = parseBooleanFlag(req.body?.rejectSensitiveRows);
      const excludedTicketIds = parseStringArray(req.body?.excludedTicketIds);

      const preview = ticketService.validateAndPrepare({
        workspaceId: req.workspace.id,
        ...payload,
        rejectSensitiveRows,
        excludedTicketIds,
      });

      res.json({
        sourceType: preview.sourceType,
        totalRows: preview.totalRows,
        validCount: preview.validCount,
        rejectedCount: preview.rejectedCount,
        piiRedactedCount: preview.piiRedactedCount,
        strippedBodyColumns: preview.strippedBodyColumns,
        privacyDisclaimer: preview.privacyDisclaimer,
        privacySummary: preview.privacySummary,
        validRows: preview.validRows,
        rejectedRows: preview.rejectedRows,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/import',
    requireWorkspace(['owner', 'admin', 'reviewer', 'member']),
    upload.single('file'),
    (req, res, next) => {
      try {
        const payload = extractUploadPayload(req);
        const rejectSensitiveRows = parseBooleanFlag(req.body?.rejectSensitiveRows);
        const excludedTicketIds = parseStringArray(req.body?.excludedTicketIds);
        const isDemo = parseBooleanFlag(req.body?.isDemo);

        const result = ticketService.commitImport({
          workspaceId: req.workspace.id,
          userId: req.user.id,
          ...payload,
          rejectSensitiveRows,
          excludedTicketIds,
          isDemo,
        });

        res.status(201).json(result);
      } catch (err) {
        next(err);
      }
    }
  );

  router.get('/imports', requireWorkspace(), (req, res) => {
    const imports = ticketService.listImports(req.workspace.id);
    res.json({ imports });
  });

  router.get('/imports/:importId/rejected.csv', requireWorkspace(), (req, res, next) => {
    try {
      const csv = ticketService.getRejectedCsv({
        workspaceId: req.workspace.id,
        importId: req.params.importId,
      });
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="rejected_tickets_${req.params.importId}.csv"`
      );
      res.send(csv);
    } catch (err) {
      next(err);
    }
  });

  router.get('/', requireWorkspace(), (req, res) => {
    const result = ticketService.listTickets({
      workspaceId: req.workspace.id,
      search: String(req.query.search || ''),
      category: String(req.query.category || ''),
      page: Number(req.query.page || 1),
      pageSize: Number(req.query.pageSize || 25),
    });
    res.json(result);
  });

  return router;
}
