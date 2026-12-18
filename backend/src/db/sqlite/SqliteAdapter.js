import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_PATH = path.join(__dirname, 'schema.sql');

export class SqliteAdapter {
  constructor(dbPath = ':memory:') {
    this.provider = 'sqlite';
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA foreign_keys = ON;');
    if (dbPath !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL;');
    }
    const schemaSql = fs.readFileSync(SCHEMA_PATH, 'utf8');
    this.db.exec(schemaSql);
    this._applyIdempotentMigrations();
  }

  _hasColumn(tableName, columnName) {
    const cols = this.db.prepare(`PRAGMA table_info(${tableName})`).all();
    return cols.some((c) => c.name === columnName);
  }

  _ensureColumn(tableName, columnName, definitionSql) {
    if (!this._hasColumn(tableName, columnName)) {
      this.db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definitionSql};`);
    }
  }

  _applyIdempotentMigrations() {
    // Phase 13 additive columns for existing SQLite databases (non-destructive)
    this._ensureColumn('analysis_runs', 'configured_primary_provider', 'TEXT');
    this._ensureColumn('analysis_runs', 'effective_provider', 'TEXT');
    this._ensureColumn('analysis_runs', 'effective_model', 'TEXT');
    this._ensureColumn('analysis_runs', 'primary_success_count', 'INTEGER NOT NULL DEFAULT 0');
    this._ensureColumn('analysis_runs', 'fallback_success_count', 'INTEGER NOT NULL DEFAULT 0');
    this._ensureColumn('analysis_runs', 'failed_attempt_count', 'INTEGER NOT NULL DEFAULT 0');
    this._ensureColumn('analysis_runs', 'total_successful_structured_tasks', 'INTEGER NOT NULL DEFAULT 0');
    this._ensureColumn('analysis_runs', 'fallback_used', 'INTEGER NOT NULL DEFAULT 0');

    this._ensureColumn(
      'topic_clusters',
      'merged_into_cluster_id',
      'TEXT REFERENCES topic_clusters(id) ON DELETE SET NULL'
    );
    this._ensureColumn(
      'topic_clusters',
      'merge_status',
      "TEXT NOT NULL DEFAULT 'active'"
    );

    this._ensureColumn(
      'article_mappings',
      'relevance_tier',
      "TEXT NOT NULL DEFAULT 'weak_candidate'"
    );
    this._ensureColumn('article_mappings', 'original_ai_status', 'TEXT');
    this._ensureColumn('article_mappings', 'validation_reasons', "TEXT NOT NULL DEFAULT '[]'");

    // Backfill historical analysis_runs attribution safely from ai_execution_logs without altering historical outputs
    const unattributedRuns = this.db
      .prepare(
        "SELECT id, ai_provider, model_name, started_at, created_at FROM analysis_runs WHERE configured_primary_provider IS NULL AND status IN ('completed', 'failed')"
      )
      .all();

    for (const run of unattributedRuns) {
      const windowStart = run.started_at || run.created_at;
      const logs = this.db
        .prepare(
          `SELECT provider_name, model_name, success, fallback_activated
           FROM ai_execution_logs
           WHERE analysis_run_id = ? AND executed_at >= ?`
        )
        .all(run.id, windowStart);

      const successes = logs.filter((l) => l.success === 1);
      const primarySuccesses = successes.filter((l) => l.fallback_activated === 0);
      const fallbackSuccesses = successes.filter((l) => l.fallback_activated === 1);
      const failedAttempts = logs.filter((l) => l.success === 0).length;

      let effectiveProvider = run.ai_provider;
      let effectiveModel = run.model_name;
      if (primarySuccesses.length > 0 && fallbackSuccesses.length > 0) {
        effectiveProvider = 'mixed';
        effectiveModel = [...new Set(successes.map((s) => s.model_name))].join(' + ');
      } else if (fallbackSuccesses.length > 0 && primarySuccesses.length === 0) {
        effectiveProvider = fallbackSuccesses[0].provider_name;
        effectiveModel = fallbackSuccesses[0].model_name;
      } else if (primarySuccesses.length > 0) {
        effectiveProvider = primarySuccesses[0].provider_name;
        effectiveModel = primarySuccesses[0].model_name;
      } else if (successes.length === 0 && logs.length === 0 && run.ai_provider === 'mock') {
        effectiveProvider = 'mock';
        effectiveModel = run.model_name;
      }

      this.db
        .prepare(
          `UPDATE analysis_runs
           SET configured_primary_provider = ?,
               effective_provider = ?,
               effective_model = ?,
               primary_success_count = ?,
               fallback_success_count = ?,
               failed_attempt_count = ?,
               total_successful_structured_tasks = ?,
               fallback_used = ?
           WHERE id = ?`
        )
        .run(
          run.ai_provider,
          effectiveProvider,
          effectiveModel,
          primarySuccesses.length,
          fallbackSuccesses.length,
          failedAttempts,
          successes.length,
          fallbackSuccesses.length > 0 ? 1 : 0,
          run.id
        );
    }

    // Backfill historical article_mappings relevance_tier & original_ai_status cleanly where missing
    this.db.exec(`
      UPDATE article_mappings
      SET original_ai_status = coverage_status,
          relevance_tier = CASE
            WHEN article_id IS NULL OR similarity_score < 0.64 THEN 'no_relevant_candidate'
            WHEN similarity_score >= 0.72 THEN 'strong_candidate'
            ELSE 'weak_candidate'
          END
      WHERE original_ai_status IS NULL;
    `);
  }

  get(sql, params = []) {
    const stmt = this.db.prepare(sql);
    return stmt.get(...params) ?? null;
  }

  all(sql, params = []) {
    const stmt = this.db.prepare(sql);
    return stmt.all(...params);
  }

  run(sql, params = []) {
    const stmt = this.db.prepare(sql);
    return stmt.run(...params);
  }

  transaction(fn) {
    this.db.exec('BEGIN');
    try {
      const result = fn(this);
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  close() {
    this.db.close();
  }
}
