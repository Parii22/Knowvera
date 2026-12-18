import { Router } from 'express';

export function createWorkspaceRouter({ workspaceService, auditService, requireAuth, requireWorkspace }) {
  const router = Router();

  router.use(requireAuth);

  router.get('/', (req, res) => {
    const workspaces = workspaceService.listUserWorkspaces(req.user.id);
    res.json({ workspaces });
  });

  router.post('/', (req, res, next) => {
    try {
      const { name, description } = req.body || {};
      const workspace = workspaceService.createWorkspace({
        userId: req.user.id,
        name,
        description,
      });
      res.status(201).json({ workspace });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:workspaceId', requireWorkspace(), (req, res) => {
    res.json({ workspace: req.workspace });
  });

  router.patch('/:workspaceId', requireWorkspace(['owner', 'admin']), (req, res, next) => {
    try {
      const { name, description, settings } = req.body || {};
      const workspace = workspaceService.updateWorkspace({
        workspaceId: req.workspace.id,
        userId: req.user.id,
        name,
        description,
        settings,
      });
      res.json({ workspace });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:workspaceId/members', requireWorkspace(), (req, res) => {
    const members = workspaceService.listMembers({
      workspaceId: req.workspace.id,
      userId: req.user.id,
    });
    res.json({ members });
  });

  router.post('/:workspaceId/members', requireWorkspace(['owner', 'admin']), (req, res, next) => {
    try {
      const { email, role } = req.body || {};
      const member = workspaceService.addMember({
        workspaceId: req.workspace.id,
        actorId: req.user.id,
        email,
        role,
      });
      res.status(201).json({ member });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:workspaceId/audit-logs', requireWorkspace(), (req, res) => {
    const limit = Math.min(Number(req.query.limit || 50), 200);
    const logs = auditService.listByWorkspace(req.workspace.id, limit);
    res.json({ logs });
  });

  return router;
}
