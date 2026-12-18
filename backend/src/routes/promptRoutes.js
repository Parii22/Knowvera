import { Router } from 'express';

export function createPromptRouter({ promptService, aiRunner, requireAuth, requireWorkspace }) {
  const router = Router();
  router.use(requireAuth);

  router.get('/', requireWorkspace(), (req, res) => {
    const prompts = promptService.listPrompts(req.workspace.id);
    res.json({ prompts });
  });

  router.post('/:promptKey/versions', requireWorkspace(['owner', 'admin']), (req, res, next) => {
    try {
      const { version, name, systemInstruction, userTemplate } = req.body || {};
      const prompt = promptService.createVersion({
        workspaceId: req.workspace.id,
        userId: req.user.id,
        promptKey: req.params.promptKey,
        version,
        name,
        systemInstruction,
        userTemplate,
      });
      res.status(201).json({ prompt });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:promptKey/test', requireWorkspace(), async (req, res, next) => {
    try {
      const result = await aiRunner.runPrompt({
        workspaceId: req.workspace.id,
        promptKey: req.params.promptKey,
        payload: req.body?.payload || {},
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
