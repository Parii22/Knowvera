import { Router } from 'express';

export function createReviewRouter({ reviewService, requireAuth, requireWorkspace }) {
  const router = Router();
  router.use(requireAuth);

  router.get('/gaps/:gapId', requireWorkspace(), (req, res, next) => {
    try {
      const gap = reviewService.getGapDetail({
        workspaceId: req.workspace.id,
        gapId: req.params.gapId,
      });
      res.json({ gap });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/gaps/:gapId/decisions',
    requireWorkspace(['owner', 'admin', 'reviewer']),
    (req, res, next) => {
      try {
        const { decision, updatedClassification, comments } = req.body || {};
        const gap = reviewService.submitDecision({
          workspaceId: req.workspace.id,
          reviewerId: req.user.id,
          gapId: req.params.gapId,
          decision,
          updatedClassification,
          comments,
        });
        res.status(201).json({ gap });
      } catch (err) {
        next(err);
      }
    }
  );

  router.get('/publications', requireWorkspace(), (req, res) => {
    const publications = reviewService.listPublications(req.workspace.id);
    res.json({ publications });
  });

  router.post(
    '/publications',
    requireWorkspace(['owner', 'admin', 'reviewer']),
    (req, res, next) => {
      try {
        const publication = reviewService.recordPublication({
          workspaceId: req.workspace.id,
          userId: req.user.id,
          ...(req.body || {}),
        });
        res.status(201).json({ publication });
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
