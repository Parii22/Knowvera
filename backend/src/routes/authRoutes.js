import { Router } from 'express';

export function createAuthRouter({ authProvider, requireAuth }) {
  const router = Router();

  router.get('/config', (_req, res) => {
    res.json({ provider: authProvider.provider });
  });

  router.post('/register', async (req, res, next) => {
    try {
      const { email, password, fullName } = req.body || {};
      const result = await authProvider.register({ email, password, fullName });
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/login', async (req, res, next) => {
    try {
      const { email, password } = req.body || {};
      const result = await authProvider.login({ email, password });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/logout', (_req, res) => {
    res.json({ ok: true });
  });

  router.get('/me', requireAuth, (req, res) => {
    res.json({ user: req.user, provider: authProvider.provider });
  });

  return router;
}
