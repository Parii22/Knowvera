import crypto from 'node:crypto';

export class AuditService {
  constructor(db) {
    this.db = db;
  }

  log({ workspaceId = null, actorId = null, action, entityType, entityId = null, metadata = {} }) {
    const id = crypto.randomUUID();
    this.db.run(
      `INSERT INTO audit_logs (id, workspace_id, actor_id, action, entity_type, entity_id, metadata)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [id, workspaceId, actorId, action, entityType, entityId, JSON.stringify(metadata)]
    );
    return id;
  }

  listByWorkspace(workspaceId, limit = 50) {
    const rows = this.db.all(
      `SELECT a.id, a.workspace_id, a.actor_id, p.email AS actor_email, p.full_name AS actor_name,
              a.action, a.entity_type, a.entity_id, a.metadata, a.created_at
       FROM audit_logs a
       LEFT JOIN profiles p ON p.id = a.actor_id
       WHERE a.workspace_id = ?
       ORDER BY a.created_at DESC
       LIMIT ?`,
      [workspaceId, limit]
    );
    return rows.map((r) => ({ ...r, metadata: JSON.parse(r.metadata || '{}') }));
  }
}
