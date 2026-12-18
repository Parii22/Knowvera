import { Router } from 'express';

export function createBriefRouter({ briefService, requireAuth, requireWorkspace }) {
  const router = Router();
  router.use(requireAuth);

  router.get('/', requireWorkspace(), (req, res) => {
    const status = req.query.status ? String(req.query.status) : '';
    const briefs = briefService.listBriefs({ workspaceId: req.workspace.id, status });
    res.json({ briefs });
  });

  router.post('/generate', requireWorkspace(), async (req, res, next) => {
    try {
      const { knowledgeGapId } = req.body || {};
      const brief = await briefService.generateBrief({
        workspaceId: req.workspace.id,
        userId: req.user.id,
        knowledgeGapId,
      });
      res.status(201).json({ brief });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:briefId', requireWorkspace(), (req, res, next) => {
    try {
      const brief = briefService.getBrief({
        workspaceId: req.workspace.id,
        briefId: req.params.briefId,
      });
      res.json({ brief });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/:briefId', requireWorkspace(), (req, res, next) => {
    try {
      const brief = briefService.updateBrief({
        workspaceId: req.workspace.id,
        userId: req.user.id,
        briefId: req.params.briefId,
        patch: req.body || {},
      });
      res.json({ brief });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:briefId/decide', requireWorkspace(['owner', 'admin', 'reviewer']), (req, res, next) => {
    try {
      const brief = briefService.decideBrief({
        workspaceId: req.workspace.id,
        userId: req.user.id,
        briefId: req.params.briefId,
        decision: req.body?.decision,
      });
      res.json({ brief });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:briefId/export.md', requireWorkspace(), (req, res, next) => {
    try {
      const md = briefService.exportBriefMarkdown({
        workspaceId: req.workspace.id,
        briefId: req.params.briefId,
      });
      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="article_brief_${req.params.briefId}.md"`
      );
      res.send(md);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
