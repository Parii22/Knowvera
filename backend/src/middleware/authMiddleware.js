import { ForbiddenError, UnauthorizedError, ValidationError } from '../utils/errors.js';

export function createAuthMiddleware({ authProvider, workspaceService }) {
  async function requireAuth(req, _res, next) {
    try {
      const header = req.headers.authorization || '';
      const [scheme, token] = header.split(' ');
      if (scheme !== 'Bearer' || !token) {
        throw new UnauthorizedError('Missing or invalid Authorization Bearer token.');
      }
      req.user = await authProvider.verifyToken(token);
      next();
    } catch (err) {
      next(err);
    }
  }

  function requireWorkspace(allowedRoles = null) {
    return (req, _res, next) => {
      try {
        const workspaceId = req.params.workspaceId || req.headers['x-workspace-id'];
        if (!workspaceId) {
          throw new ValidationError('Workspace ID (route param or X-Workspace-Id header) is required.');
        }
        const workspace = workspaceService.getWorkspaceForMember(workspaceId, req.user.id);
        if (allowedRoles && !allowedRoles.includes(workspace.role)) {
          throw new ForbiddenError(`Requires one of roles: ${allowedRoles.join(', ')}`);
        }
        req.workspace = workspace;
        next();
      } catch (err) {
        next(err);
      }
    };
  }

  return { requireAuth, requireWorkspace };
}
