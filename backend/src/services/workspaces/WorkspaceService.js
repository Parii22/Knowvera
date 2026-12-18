import crypto from 'node:crypto';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../../utils/errors.js';

function slugify(name) {
  const base = String(name)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const suffix = crypto.randomBytes(3).toString('hex');
  return `${base || 'workspace'}-${suffix}`;
}

function formatWorkspace(row, role = null) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    description: row.description,
    createdBy: row.created_by,
    settings: typeof row.settings === 'string' ? JSON.parse(row.settings) : row.settings,
    role: role ?? row.role ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class WorkspaceService {
  constructor({ db, auditService, defaultConfig }) {
    this.db = db;
    this.audit = auditService;
    this.defaultConfig = defaultConfig;
  }

  defaultSettings() {
    return {
      similarityThreshold: this.defaultConfig.defaultSimilarityThreshold,
      weights: { ...this.defaultConfig.defaultWeights },
      retentionDays: this.defaultConfig.defaultRetentionDays,
      contradictionPriorityFloor: 72,
    };
  }

  createWorkspace({ userId, name, description = '' }) {
    const cleanName = String(name || '').trim();
    if (cleanName.length < 2 || cleanName.length > 80) {
      throw new ValidationError('Workspace name must be between 2 and 80 characters.');
    }

    const workspaceId = crypto.randomUUID();
    const memberId = crypto.randomUUID();
    const slug = slugify(cleanName);
    const settings = this.defaultSettings();

    this.db.transaction(() => {
      this.db.run(
        `INSERT INTO workspaces (id, name, slug, description, created_by, settings)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [workspaceId, cleanName, slug, String(description || '').trim(), userId, JSON.stringify(settings)]
      );
      this.db.run(
        `INSERT INTO workspace_members (id, workspace_id, user_id, role)
         VALUES (?, ?, ?, 'owner')`,
        [memberId, workspaceId, userId]
      );
      this.audit.log({
        workspaceId,
        actorId: userId,
        action: 'workspace.created',
        entityType: 'workspace',
        entityId: workspaceId,
        metadata: { name: cleanName, slug },
      });
    });

    const row = this.db.get('SELECT * FROM workspaces WHERE id = ?', [workspaceId]);
    return formatWorkspace(row, 'owner');
  }

  listUserWorkspaces(userId) {
    const rows = this.db.all(
      `SELECT w.*, wm.role
       FROM workspaces w
       INNER JOIN workspace_members wm ON wm.workspace_id = w.id
       WHERE wm.user_id = ?
       ORDER BY w.created_at DESC`,
      [userId]
    );
    return rows.map((r) => formatWorkspace(r));
  }

  getWorkspaceForMember(workspaceId, userId) {
    const row = this.db.get(
      `SELECT w.*, wm.role
       FROM workspaces w
       INNER JOIN workspace_members wm ON wm.workspace_id = w.id
       WHERE w.id = ? AND wm.user_id = ?`,
      [workspaceId, userId]
    );
    if (!row) {
      const exists = this.db.get('SELECT id FROM workspaces WHERE id = ?', [workspaceId]);
      if (!exists) throw new NotFoundError('Workspace not found.');
      throw new ForbiddenError('You do not have access to this workspace.');
    }
    return formatWorkspace(row);
  }

  updateWorkspace({ workspaceId, userId, name, description, settings }) {
    const ws = this.getWorkspaceForMember(workspaceId, userId);
    if (!['owner', 'admin'].includes(ws.role)) {
      throw new ForbiddenError('Only workspace owners or admins can update workspace settings.');
    }

    const nextName = name !== undefined ? String(name).trim() : ws.name;
    if (nextName.length < 2 || nextName.length > 80) {
      throw new ValidationError('Workspace name must be between 2 and 80 characters.');
    }
    const nextDescription =
      description !== undefined ? String(description).trim() : ws.description || '';

    let nextSettings = { ...ws.settings };
    if (settings) {
      if (settings.similarityThreshold !== undefined) {
        const t = Number(settings.similarityThreshold);
        if (Number.isNaN(t) || t < 0.1 || t > 0.99) {
          throw new ValidationError('Similarity threshold must be between 0.10 and 0.99.');
        }
        nextSettings.similarityThreshold = Number(t.toFixed(4));
      }
      if (settings.weights) {
        const f = Number(settings.weights.frequency ?? nextSettings.weights.frequency);
        const s = Number(settings.weights.severity ?? nextSettings.weights.severity);
        const r = Number(settings.weights.recency ?? nextSettings.weights.recency);
        if ([f, s, r].some((v) => Number.isNaN(v) || v < 0 || v > 1)) {
          throw new ValidationError('Priority weights must each be between 0 and 1.');
        }
        const sum = f + s + r;
        if (Math.abs(sum - 1) > 0.01) {
          throw new ValidationError('Priority weights (frequency + severity + recency) must sum to 1.0.');
        }
        nextSettings.weights = {
          frequency: Number(f.toFixed(4)),
          severity: Number(s.toFixed(4)),
          recency: Number(r.toFixed(4)),
        };
      }
      if (settings.retentionDays !== undefined) {
        const days = Number(settings.retentionDays);
        if (!Number.isInteger(days) || days < 7 || days > 3650) {
          throw new ValidationError('Retention days must be an integer between 7 and 3650.');
        }
        nextSettings.retentionDays = days;
      }
      if (settings.contradictionPriorityFloor !== undefined) {
        const floor = Number(settings.contradictionPriorityFloor);
        if (Number.isNaN(floor) || floor < 0 || floor > 100) {
          throw new ValidationError('Contradiction priority floor must be between 0 and 100.');
        }
        nextSettings.contradictionPriorityFloor = Number(floor.toFixed(2));
      }
    }

    this.db.run(
      `UPDATE workspaces
       SET name = ?, description = ?, settings = ?, updated_at = datetime('now')
       WHERE id = ?`,
      [nextName, nextDescription, JSON.stringify(nextSettings), workspaceId]
    );

    this.audit.log({
      workspaceId,
      actorId: userId,
      action: 'workspace.updated',
      entityType: 'workspace',
      entityId: workspaceId,
      metadata: { name: nextName, settings: nextSettings },
    });

    return this.getWorkspaceForMember(workspaceId, userId);
  }

  listMembers({ workspaceId, userId }) {
    this.getWorkspaceForMember(workspaceId, userId);
    return this.db.all(
      `SELECT wm.id, wm.user_id, wm.role, wm.created_at, p.email, p.full_name
       FROM workspace_members wm
       INNER JOIN profiles p ON p.id = wm.user_id
       WHERE wm.workspace_id = ?
       ORDER BY wm.created_at ASC`,
      [workspaceId]
    );
  }

  addMember({ workspaceId, actorId, email, role = 'reviewer' }) {
    const ws = this.getWorkspaceForMember(workspaceId, actorId);
    if (!['owner', 'admin'].includes(ws.role)) {
      throw new ForbiddenError('Only workspace owners or admins can add members.');
    }
    if (!['admin', 'reviewer', 'member'].includes(role)) {
      throw new ValidationError('Role must be admin, reviewer, or member.');
    }

    const cleanEmail = String(email || '').trim().toLowerCase();
    const profile = this.db.get('SELECT id, email, full_name FROM profiles WHERE email = ?', [
      cleanEmail,
    ]);
    if (!profile) {
      throw new NotFoundError('No registered user found with that email.');
    }

    const existing = this.db.get(
      'SELECT id FROM workspace_members WHERE workspace_id = ? AND user_id = ?',
      [workspaceId, profile.id]
    );
    if (existing) {
      throw new ConflictError('User is already a member of this workspace.');
    }

    const id = crypto.randomUUID();
    this.db.run(
      `INSERT INTO workspace_members (id, workspace_id, user_id, role)
       VALUES (?, ?, ?, ?)`,
      [id, workspaceId, profile.id, role]
    );

    this.audit.log({
      workspaceId,
      actorId,
      action: 'workspace.member_added',
      entityType: 'workspace_member',
      entityId: id,
      metadata: { memberEmail: profile.email, role },
    });

    return {
      id,
      user_id: profile.id,
      email: profile.email,
      full_name: profile.full_name,
      role,
    };
  }
}
