import { Router } from 'express';

export function createAnalysisRouter({
  orchestrator,
  clusterMergeService = null,
  aiManager = null,
  requireAuth,
  requireWorkspace,
}) {
  const router = Router();
  router.use(requireAuth);

  router.get('/ai-health', requireWorkspace(), (req, res) => {
    if (!aiManager) {
      return res.json({ primaryProvider: null, fallbackProvider: null, providers: [], recentLogs: [] });
    }
    res.json(aiManager.getHealthSnapshot(req.workspace.id));
  });

  router.get('/runs', requireWorkspace(), (req, res) => {
    const runs = orchestrator.listRuns(req.workspace.id);
    res.json({ runs });
  });

  router.post('/runs', requireWorkspace(['owner', 'admin', 'reviewer', 'member']), (req, res, next) => {
    try {
      const force = Boolean(req.body?.force);
      const run = orchestrator.startRun({
        workspace: req.workspace,
        userId: req.user.id,
        force,
      });
      res.status(202).json({ run });
    } catch (err) {
      next(err);
    }
  });

  router.get('/runs/:runId', requireWorkspace(), (req, res, next) => {
    try {
      const run = orchestrator.getRun({
        workspaceId: req.workspace.id,
        runId: req.params.runId,
      });
      res.json({ run });
    } catch (err) {
      next(err);
    }
  });

  router.post('/runs/:runId/retry', requireWorkspace(), (req, res, next) => {
    try {
      const run = orchestrator.retryRun({
        workspace: req.workspace,
        userId: req.user.id,
        runId: req.params.runId,
      });
      res.status(202).json({ run });
    } catch (err) {
      next(err);
    }
  });

  router.get('/clusters', requireWorkspace(), (req, res) => {
    const runId = req.query.runId ? String(req.query.runId) : null;
    const data = orchestrator.listClusters({
      workspaceId: req.workspace.id,
      runId,
    });
    res.json(data);
  });

  router.get('/mappings', requireWorkspace(), (req, res) => {
    const runId = req.query.runId ? String(req.query.runId) : null;
    const coverageStatus = req.query.coverageStatus ? String(req.query.coverageStatus) : '';
    const data = orchestrator.listMappings({
      workspaceId: req.workspace.id,
      runId,
      coverageStatus,
    });
    res.json(data);
  });

  router.get('/maintenance', requireWorkspace(), (req, res) => {
    const runId = req.query.runId ? String(req.query.runId) : null;
    const category = req.query.category ? String(req.query.category) : '';
    const data = orchestrator.listMaintenanceFindings({
      workspaceId: req.workspace.id,
      runId,
      category,
    });
    res.json(data);
  });

  router.get('/dashboard', requireWorkspace(), (req, res) => {
    const summary = orchestrator.getDashboardSummary(req.workspace.id);
    res.json(summary);
  });

  router.get('/gaps', requireWorkspace(), (req, res) => {
    const data = orchestrator.listKnowledgeGaps({
      workspaceId: req.workspace.id,
      runId: req.query.runId ? String(req.query.runId) : null,
      gapType: req.query.gapType ? String(req.query.gapType) : '',
      coverageStatus: req.query.coverageStatus ? String(req.query.coverageStatus) : '',
      reviewStatus: req.query.reviewStatus ? String(req.query.reviewStatus) : '',
      search: req.query.search ? String(req.query.search) : '',
    });
    res.json(data);
  });

  router.get('/gaps/export', requireWorkspace(), (req, res) => {
    const format = String(req.query.format || 'csv').toLowerCase();
    const runId = req.query.runId ? String(req.query.runId) : null;
    const content = orchestrator.exportKnowledgeGaps({
      workspaceId: req.workspace.id,
      runId,
      format,
    });
    if (format === 'json') {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="knowledge_gap_report.json"');
    } else if (format === 'md' || format === 'markdown') {
      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="knowledge_gap_report.md"');
    } else {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="knowledge_gap_report.csv"');
    }
    res.send(content);
  });

  router.get('/cluster-merges', requireWorkspace(), (req, res, next) => {
    try {
      if (!clusterMergeService) {
        return res.json({ runId: null, suggestions: [] });
      }
      const runId = req.query.runId ? String(req.query.runId) : null;
      const data = clusterMergeService.listSuggestions({
        workspaceId: req.workspace.id,
        runId,
      });
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/cluster-merges/:suggestionId/decision',
    requireWorkspace(['owner', 'admin', 'reviewer']),
    (req, res, next) => {
      try {
        if (!clusterMergeService) {
          return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Merge service unavailable.' } });
        }
        const data = clusterMergeService.decideSuggestion({
          workspaceId: req.workspace.id,
          reviewerId: req.user.id,
          suggestionId: req.params.suggestionId,
          decision: req.body?.decision,
          comment: req.body?.comment || '',
          mergedTopicName: req.body?.mergedTopicName || null,
        });
        res.json(data);
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
