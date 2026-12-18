import crypto from 'node:crypto';
import { NotFoundError, ValidationError } from '../../utils/errors.js';
import { DEFAULT_PROMPTS, SCHEMA_BY_PROMPT_KEY } from './PromptRegistry.js';

export class PromptService {
  constructor({ db, auditService }) {
    this.db = db;
    this.audit = auditService;
    this.seedDefaults();
  }

  seedDefaults() {
    for (const p of DEFAULT_PROMPTS) {
      const existing = this.db.get(
        'SELECT id FROM prompt_versions WHERE workspace_id IS NULL AND prompt_key = ? AND version = ?',
        [p.prompt_key, p.version]
      );
      if (!existing) {
        this.db.run(
          `INSERT INTO prompt_versions (
            id, workspace_id, prompt_key, version, name, system_instruction,
            user_template, input_schema, output_schema, is_active
          ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, 1)`,
          [
            crypto.randomUUID(),
            p.prompt_key,
            p.version,
            p.name,
            p.system_instruction,
            p.user_template,
            JSON.stringify(p.input_schema),
            JSON.stringify(p.output_schema),
          ]
        );
      } else if (existing.system_instruction !== p.system_instruction) {
        this.db.run(
          'UPDATE prompt_versions SET system_instruction = ?, user_template = ? WHERE id = ?',
          [p.system_instruction, p.user_template, existing.id]
        );
      }
    }
  }

  listPrompts(workspaceId) {
    const rows = this.db.all(
      `SELECT * FROM prompt_versions
       WHERE workspace_id IS NULL OR workspace_id = ?
       ORDER BY prompt_key ASC, created_at DESC`,
      [workspaceId]
    );
    return rows.map((r) => ({
      ...r,
      is_active: Boolean(r.is_active),
      input_schema: JSON.parse(r.input_schema || '{}'),
      output_schema: JSON.parse(r.output_schema || '{}'),
    }));
  }

  getActivePrompt({ workspaceId, promptKey }) {
    if (!SCHEMA_BY_PROMPT_KEY[promptKey]) {
      throw new ValidationError(`Unknown prompt_key: ${promptKey}`);
    }
    const wsPrompt = this.db.get(
      `SELECT * FROM prompt_versions
       WHERE workspace_id = ? AND prompt_key = ? AND is_active = 1
       ORDER BY created_at DESC LIMIT 1`,
      [workspaceId, promptKey]
    );
    const row =
      wsPrompt ||
      this.db.get(
        `SELECT * FROM prompt_versions
         WHERE workspace_id IS NULL AND prompt_key = ? AND is_active = 1
         ORDER BY created_at DESC LIMIT 1`,
        [promptKey]
      );
    if (!row) throw new NotFoundError(`No active prompt found for ${promptKey}`);
    return {
      ...row,
      is_active: Boolean(row.is_active),
      input_schema: JSON.parse(row.input_schema || '{}'),
      output_schema: JSON.parse(row.output_schema || '{}'),
      zodSchema: SCHEMA_BY_PROMPT_KEY[promptKey],
    };
  }

  getActiveVersionSnapshot(workspaceId) {
    const keys = Object.keys(SCHEMA_BY_PROMPT_KEY);
    const snapshot = {};
    for (const k of keys) {
      const p = this.getActivePrompt({ workspaceId, promptKey: k });
      snapshot[k] = p.version;
    }
    return snapshot;
  }

  createVersion({ workspaceId, userId, promptKey, version, name, systemInstruction, userTemplate }) {
    if (!SCHEMA_BY_PROMPT_KEY[promptKey]) {
      throw new ValidationError(`Unknown prompt_key: ${promptKey}`);
    }
    if (!version || !systemInstruction || !userTemplate) {
      throw new ValidationError('version, systemInstruction, and userTemplate are required.');
    }

    const base = this.getActivePrompt({ workspaceId, promptKey });
    const id = crypto.randomUUID();

    this.db.transaction(() => {
      this.db.run(
        'UPDATE prompt_versions SET is_active = 0 WHERE workspace_id = ? AND prompt_key = ?',
        [workspaceId, promptKey]
      );
      this.db.run(
        `INSERT INTO prompt_versions (
          id, workspace_id, prompt_key, version, name, system_instruction,
          user_template, input_schema, output_schema, is_active
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        [
          id,
          workspaceId,
          promptKey,
          String(version).trim(),
          name ? String(name).trim() : base.name,
          String(systemInstruction).trim(),
          String(userTemplate).trim(),
          JSON.stringify(base.input_schema),
          JSON.stringify(base.output_schema),
        ]
      );
      this.audit.log({
        workspaceId,
        actorId: userId,
        action: 'prompt.version_created',
        entityType: 'prompt_version',
        entityId: id,
        metadata: { promptKey, version },
      });
    });

    return this.getActivePrompt({ workspaceId, promptKey });
  }
}
