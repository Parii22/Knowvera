import { Router } from 'express';
import multer from 'multer';
import { ValidationError } from '../utils/errors.js';
import { listAvailableConnectors } from '../services/ingestion/connectors/ConnectorRegistry.js';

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
      filename: req.body.filename || 'articles.json',
      mimetype: 'application/json',
    };
  }
  if (typeof req.body?.content === 'string') {
    return {
      buffer: Buffer.from(req.body.content, 'utf8'),
      filename: req.body.filename || 'articles.csv',
      mimetype: req.body.mimetype || 'text/csv',
    };
  }
  throw new ValidationError('Provide a CSV/JSON file upload or records array.');
}

export function createArticleRouter({ articleService, requireAuth, requireWorkspace, maxUploadFileBytes }) {
  const router = Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxUploadFileBytes },
  });

  router.use(requireAuth);

  router.get('/template', (_req, res) => {
    const csv = articleService.getTemplateCsv();
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="knowledge_articles_template.csv"');
    res.send(csv);
  });

  router.get('/connectors', requireWorkspace(), (_req, res) => {
    res.json({ connectors: listAvailableConnectors() });
  });

  router.post('/preview', requireWorkspace(), upload.single('file'), (req, res, next) => {
    try {
      const payload = extractUploadPayload(req);
      const preview = articleService.validateAndPrepare({
        workspaceId: req.workspace.id,
        ...payload,
      });
      res.json(preview);
    } catch (err) {
      next(err);
    }
  });

  router.post('/import', requireWorkspace(), upload.single('file'), (req, res, next) => {
    try {
      const payload = extractUploadPayload(req);
      const isDemo = req.body?.isDemo === true || req.body?.isDemo === 'true';
      const result = articleService.commitImport({
        workspaceId: req.workspace.id,
        userId: req.user.id,
        ...payload,
        isDemo,
      });
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/imports', requireWorkspace(), (req, res) => {
    res.json({ imports: articleService.listImports(req.workspace.id) });
  });

  router.get('/imports/:importId/rejected.csv', requireWorkspace(), (req, res, next) => {
    try {
      const csv = articleService.getRejectedCsv({
        workspaceId: req.workspace.id,
        importId: req.params.importId,
      });
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="rejected_articles_${req.params.importId}.csv"`
      );
      res.send(csv);
    } catch (err) {
      next(err);
    }
  });

  router.get('/', requireWorkspace(), (req, res) => {
    const result = articleService.listArticles({
      workspaceId: req.workspace.id,
      search: String(req.query.search || ''),
      status: String(req.query.status || ''),
      category: String(req.query.category || ''),
      page: Number(req.query.page || 1),
      pageSize: Number(req.query.pageSize || 25),
    });
    res.json(result);
  });

  router.get('/:id', requireWorkspace(), (req, res, next) => {
    try {
      const article = articleService.getArticle({
        workspaceId: req.workspace.id,
        id: req.params.id,
      });
      res.json({ article });
    } catch (err) {
      next(err);
    }
  });

  router.post('/', requireWorkspace(), (req, res, next) => {
    try {
      const article = articleService.createManualArticle({
        workspaceId: req.workspace.id,
        userId: req.user.id,
        data: req.body || {},
      });
      res.status(201).json({ article });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/:id', requireWorkspace(), (req, res, next) => {
    try {
      const article = articleService.updateArticle({
        workspaceId: req.workspace.id,
        userId: req.user.id,
        id: req.params.id,
        patch: req.body || {},
      });
      res.json({ article });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:id', requireWorkspace(['owner', 'admin']), (req, res, next) => {
    try {
      const result = articleService.deleteArticle({
        workspaceId: req.workspace.id,
        userId: req.user.id,
        id: req.params.id,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
