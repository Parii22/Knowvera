import { Router } from 'express';

export function createMetricsRouter({ repeatTicketService, requireAuth, requireWorkspace }) {
  const router = Router();
  router.use(requireAuth);

  router.get('/', requireWorkspace(), (req, res) => {
    const metrics = repeatTicketService.listMetrics({ workspaceId: req.workspace.id });
    res.json({ metrics });
  });

  router.post('/compute', requireWorkspace(), async (req, res, next) => {
    try {
      const windowDays = Number(req.body?.windowDays || 30);
      const similarityThreshold = Number(
        req.body?.similarityThreshold ??
          Math.max(0.58, (req.workspace.settings?.similarityThreshold ?? 0.78) - 0.14)
      );
      const data = await repeatTicketService.computeForWorkspace({
        workspaceId: req.workspace.id,
        userId: req.user.id,
        windowDays,
        similarityThreshold,
      });
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
