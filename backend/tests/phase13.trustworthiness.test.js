import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { SqliteAdapter } from '../src/db/sqlite/SqliteAdapter.js';
import { CoverageEvaluationService } from '../src/services/analysis/CoverageEvaluationService.js';
import { PriorityScoringService } from '../src/services/analysis/PriorityScoringService.js';
import { classifyCandidateRelevance } from '../src/services/vector/VectorStore.js';
import { requestApp as request } from './helpers/testRequest.js';

const tempFiles = [];

function newDbPath() {
  const dbPath = path.join(
    os.tmpdir(),
    `kgd-phase13-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`
  );
  tempFiles.push(dbPath);
  return dbPath;
}

afterEach(() => {
  while (tempFiles.length > 0) {
    const file = tempFiles.pop();
    for (const ext of ['', '-wal', '-shm']) {
      if (fs.existsSync(file + ext)) fs.unlinkSync(file + ext);
    }
  }
});

describe('Phase 13: Trustworthiness, Attribution, Merge Workflow & Risk Priority', () => {
  it('1. accurately attributes mixed-provider and fallback-only runs from ai_execution_logs', async () => {
    const dbPath = newDbPath();
    let callIdx = 0;

    const fakePrimary = {
      providerName: 'gemini',
      modelName: 'gemini-3-flash-preview',
      embeddingModel: 'mock-embedding-local',
      async embedTexts(texts) {
        const { MockAIProvider } = await import('../src/services/ai/MockAIProvider.js');
        return new MockAIProvider().embedTexts(texts);
      },
      async generateStructuredJSON({ promptKey }) {
        callIdx += 1;
        if (promptKey === 'topic_clustering') {
          return {
            text: JSON.stringify({
              clusters: [
                {
                  topic_name: 'Webhook 429 Rate Limiting',
                  topic_description: 'API webhooks returning 429',
                  representative_questions: ['Webhook hitting 429 rate limit'],
                  ticket_ids: ['T-MIX-1'],
                  frequency: 1,
                  confidence: 0.95,
                  relevant_keywords: ['webhook', '429'],
                },
              ],
              ambiguous_ticket_ids: [],
            }),
            usage: { inputTokens: 80, outputTokens: 40, totalTokens: 120 },
          };
        }
        // Fail on audit_articles to force fallback in the SAME run -> mixed provider!
        const err = new Error('429 temporary burst');
        err.status = 429;
        throw err;
      },
    };

    const fakeFallback = {
      providerName: 'groq',
      modelName: 'qwen/qwen3.8-27b',
      embeddingModel: 'none',
      async generateStructuredJSON() {
        return {
          text: JSON.stringify({ findings: [] }),
          usage: { inputTokens: 60, outputTokens: 20, totalTokens: 80 },
        };
      },
    };

    const { app, db, services } = createApp({
      SQLITE_DB_PATH: dbPath,
      NODE_ENV: 'test',
      aiProvider: fakePrimary,
      fallbackAiProvider: fakeFallback,
      AI_MAX_RETRIES: 0,
      AI_RETRY_BASE_DELAY_MS: 5,
    });

    const reg = await request(app).post('/api/auth/register').send({
      email: 'p13-mix@example.com',
      password: 'Password123!',
    });
    const token = reg.body.accessToken;
    const ws = await request(app)
      .post('/api/workspaces')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Attribution WS' });
    const wsId = ws.body.workspace.id;

    await request(app)
      .post('/api/tickets/import')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({
        records: [
          {
            ticket_id: 'T-MIX-1',
            subject: 'Webhook hitting 429 rate limit',
            created_at: '2026-11-15T10:00:00Z',
          },
        ],
      });

    await request(app)
      .post('/api/articles/import')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({
        records: [
          {
            article_id: 'KB-SLA',
            title: 'Support SLA Escalation Hours',
            content: 'Enterprise tickets receive 24-hour escalation turnaround.',
            category: 'Support',
            last_updated: '2026-10-01T00:00:00Z',
            status: 'published',
          },
        ],
      });

    const startRes = await request(app)
      .post('/api/analysis/runs')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({});
    expect(startRes.status).toBe(202);
    await services.orchestrator.waitForRun(startRes.body.run.id);

    const runRes = await request(app)
      .get(`/api/analysis/runs/${startRes.body.run.id}`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId);
    expect(runRes.status).toBe(200);
    expect(runRes.body.run.configured_primary_provider).toBe('gemini');
    expect(runRes.body.run.effective_provider).toBe('mixed');
    expect(runRes.body.run.effective_model).toContain('gemini-3-flash-preview');
    expect(runRes.body.run.effective_model).toContain('qwen/qwen3.8-27b');
    expect(runRes.body.run.primary_success_count).toBe(1);
    expect(runRes.body.run.fallback_success_count).toBe(1);
    expect(runRes.body.run.failed_attempt_count).toBe(1);
    expect(runRes.body.run.total_successful_structured_tasks).toBe(2);
    expect(runRes.body.run.fallback_used).toBe(true);
    expect(runRes.body.run.taskProviderBreakdown.length).toBeGreaterThanOrEqual(2);

    const dashRes = await request(app)
      .get('/api/analysis/dashboard')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId);
    expect(dashRes.status).toBe(200);
    expect(dashRes.body.latestRun.effective_provider).toBe('mixed');
    expect(dashRes.body.latestRun.fallback_used).toBe(true);
    expect(callIdx).toBe(2);
    db.close();
  });

  it('2 & 5. enforces retrieval relevance tiers and escalates weak or inconsistent coverage verdicts to NEEDS_REVIEW while preserving original_ai_status', async () => {
    expect(classifyCandidateRelevance(0.75)).toBe('strong_candidate');
    expect(classifyCandidateRelevance(0.68)).toBe('weak_candidate');
    expect(classifyCandidateRelevance(0.63)).toBe('no_relevant_candidate');

    const db = new SqliteAdapter(newDbPath());
    const userId = crypto.randomUUID();
    const wsId = crypto.randomUUID();
    const runId = crypto.randomUUID();
    const cluster1Id = crypto.randomUUID();
    const cluster2Id = crypto.randomUUID();
    const artId = crypto.randomUUID();

    db.run("INSERT INTO profiles (id, email, full_name) VALUES (?, 'v@test.local', 'Reviewer')", [
      userId,
    ]);
    db.run("INSERT INTO workspaces (id, name, slug, created_by) VALUES (?, 'W', 'w', ?)", [
      wsId,
      userId,
    ]);
    db.run(
      `INSERT INTO analysis_runs (id, workspace_id, triggered_by, status, ai_provider, model_name, embedding_model, similarity_threshold, priority_weights)
       VALUES (?, ?, ?, 'running', 'gemini', 'g', 'e', 0.78, '{}')`,
      [runId, wsId, userId]
    );
    db.run(
      `INSERT INTO topic_clusters (id, workspace_id, analysis_run_id, topic_name, topic_description, ticket_frequency, confidence)
       VALUES (?, ?, ?, '2FA Weak Covered', 'desc', 3, 0.9), (?, ?, ?, '2FA Partial Empty', 'desc', 3, 0.9)`,
      [cluster1Id, wsId, runId, cluster2Id, wsId, runId]
    );
    db.run(
      `INSERT INTO knowledge_articles (id, workspace_id, external_article_id, title, content, category, last_updated, status)
       VALUES (?, ?, 'KB-1', '2FA Guide', 'Use saved backup verification codes to reset 2FA.', 'Auth', '2026-10-01', 'published')`,
      [artId, wsId]
    );

    const mockResponses = [
      // Cluster 1: Weak candidate (<0.72) trying to claim COVERED -> must become NEEDS_REVIEW!
      {
        coverage_status: 'COVERED',
        matched_articles: [{ article_id: 'KB-1', relevance: 'partially_relevant', covers_intent: true, notes: 'partial' }],
        explanation: 'Mentions backup codes.',
        supporting_evidence: [{ article_id: 'KB-1', excerpt: 'Use saved backup verification codes to reset 2FA.' }],
        missing_information: [],
        confidence: 0.92,
      },
      // Cluster 2: PARTIALLY_COVERED with empty missing_information -> must become NEEDS_REVIEW!
      {
        coverage_status: 'PARTIALLY_COVERED',
        matched_articles: [{ article_id: 'KB-1', relevance: 'relevant', covers_intent: true, notes: 'ok' }],
        explanation: 'Covers 2FA reset.',
        supporting_evidence: [{ article_id: 'KB-1', excerpt: 'Use saved backup verification codes to reset 2FA.' }],
        missing_information: [],
        confidence: 0.94,
      },
    ];

    const service = new CoverageEvaluationService({
      db,
      aiRunner: {
        runPrompt: async () => ({ data: mockResponses.shift() }),
      },
    });

    const articleObj = db.get('SELECT * FROM knowledge_articles WHERE id = ?', [artId]);
    const map = new Map([
      [cluster1Id, [{ article: articleObj, similarityScore: 0.68, relevanceTier: 'weak_candidate' }]],
      [cluster2Id, [{ article: articleObj, similarityScore: 0.78, relevanceTier: 'strong_candidate' }]],
    ]);

    const res = await service.evaluateRun({
      workspaceId: wsId,
      analysisRunId: runId,
      clusters: [
        { id: cluster1Id, topic_name: '2FA Weak Covered', representative_questions: ['q1'] },
        { id: cluster2Id, topic_name: '2FA Partial Empty', representative_questions: ['q2'] },
      ],
      candidateMappingsByCluster: map,
    });

    expect(res[0].coverage_status).toBe('NEEDS_REVIEW');
    expect(res[0].original_ai_status).toBe('COVERED');
    expect(res[0].relevance_tier).toBe('weak_candidate');
    expect(res[0].validation_reasons.some((r) => r.includes('0.72'))).toBe(true);

    expect(res[1].coverage_status).toBe('NEEDS_REVIEW');
    expect(res[1].original_ai_status).toBe('PARTIALLY_COVERED');
    expect(res[1].missing_information).toEqual([]); // Never fabricated!
    expect(res[1].validation_reasons.some((r) => r.includes('missing_information'))).toBe(true);

    const persistedRows = db.all('SELECT * FROM article_mappings WHERE analysis_run_id = ?', [runId]);
    expect(persistedRows).toHaveLength(2);
    expect(persistedRows.every((r) => r.coverage_status === 'NEEDS_REVIEW')).toBe(true);
    db.close();
  });

  it('3. surfaces human-controlled cluster merge suggestions, approves one preserving originals, and rejects another', async () => {
    const dbPath = newDbPath();
    const { app, db } = createApp({
      SQLITE_DB_PATH: dbPath,
      NODE_ENV: 'test',
      AI_PROVIDER: 'mock',
      AI_FALLBACK_PROVIDER: 'none',
    });

    const reg = await request(app).post('/api/auth/register').send({
      email: 'merge-reviewer@example.com',
      password: 'Password123!',
    });
    const token = reg.body.accessToken;
    const ws = await request(app)
      .post('/api/workspaces')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Merge Review WS' });
    const wsId = ws.body.workspace.id;
    const userId = reg.body.user.id;
    const runId = crypto.randomUUID();

    db.run(
      `INSERT INTO analysis_runs (id, workspace_id, triggered_by, status, ai_provider, model_name, embedding_model, similarity_threshold, priority_weights, completed_at)
       VALUES (?, ?, ?, 'completed', 'gemini', 'g', 'e', 0.78, '{"frequency":0.5,"severity":0.3,"recency":0.2}', datetime('now'))`,
      [runId, wsId, userId]
    );

    const mkTicket = (extId, subject) => {
      const id = crypto.randomUUID();
      db.run(
        `INSERT INTO support_tickets (id, workspace_id, external_ticket_id, subject_redacted, subject_normalized, ticket_created_at)
         VALUES (?, ?, ?, ?, ?, '2026-11-20T10:00:00Z')`,
        [id, wsId, extId, subject, subject.toLowerCase()]
      );
      return id;
    };
    const tVat1 = mkTicket('V1', 'How do I download VAT tax invoice PDF');
    const tVat2 = mkTicket('V2', 'Where to download tax statement receipt with business address');
    const tVatAdd = mkTicket('V3', 'Adding EU VAT number to monthly billing invoice');
    const tIos = mkTicket('M1', 'Mobile iOS app crashing on push notification');
    const tAnd = mkTicket('M2', 'Android mobile app freezes after push notification tap');

    const mkCluster = (name, desc, tickets) => {
      const cid = crypto.randomUUID();
      db.run(
        `INSERT INTO topic_clusters (id, workspace_id, analysis_run_id, topic_name, topic_description, ticket_frequency, confidence)
         VALUES (?, ?, ?, ?, ?, ?, 0.95)`,
        [cid, wsId, runId, name, desc, tickets.length]
      );
      for (const tid of tickets) {
        db.run(
          `INSERT INTO cluster_ticket_links (id, workspace_id, cluster_id, ticket_id, similarity_score)
           VALUES (?, ?, ?, ?, 0.95)`,
          [crypto.randomUUID(), wsId, cid, tid]
        );
      }
      db.run(
        `INSERT INTO article_mappings (id, workspace_id, analysis_run_id, cluster_id, article_id, similarity_score, relevance_tier, coverage_status, original_ai_status, explanation)
         VALUES (?, ?, ?, ?, NULL, 0, 'no_relevant_candidate', 'MISSING', 'MISSING', 'No doc')`,
        [crypto.randomUUID(), wsId, runId, cid]
      );
      db.run(
        `INSERT INTO knowledge_gaps (id, workspace_id, analysis_run_id, cluster_id, article_id, gap_type, coverage_status, frequency_score, severity_score, recency_score, priority_score, priority_reason, recommended_action)
         VALUES (?, ?, ?, ?, NULL, 'coverage_gap', 'MISSING', 50, 100, 80, 71, 'r', 'a')`,
        [crypto.randomUUID(), wsId, runId, cid]
      );
      return cid;
    };

    const cVatPdf = mkCluster('Download VAT Invoice PDF', 'Downloading VAT PDF invoices', [tVat1]);
    const cTaxStmt = mkCluster('Tax Statement Download', 'Downloading tax statement receipts', [tVat2]);
    const cVatAdd = mkCluster('Add EU VAT Number to Invoice', 'Adding EU VAT ID to billing settings', [tVatAdd]);
    const cIos = mkCluster('iOS Push Notification Crash', 'iOS crash on push notification', [tIos]);
    const cAnd = mkCluster('Mobile App Crash on Notification', 'Android freezes on push notification', [tAnd]);

    const listRes = await request(app)
      .get(`/api/analysis/cluster-merges?runId=${runId}`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId);
    expect(listRes.status).toBe(200);
    const suggestions = listRes.body.suggestions;
    expect(suggestions).toHaveLength(2); // VAT download pair + Mobile push crash pair; NOT Add EU VAT!

    const vatSugg = suggestions.find((s) => [s.source_cluster_id, s.target_cluster_id].includes(cVatPdf));
    const mobSugg = suggestions.find((s) => [s.source_cluster_id, s.target_cluster_id].includes(cIos));
    expect(vatSugg).toBeTruthy();
    expect([vatSugg.source_cluster_id, vatSugg.target_cluster_id]).not.toContain(cVatAdd);
    expect(mobSugg).toBeTruthy();

    // Approve VAT download merge
    const approveRes = await request(app)
      .post(`/api/analysis/cluster-merges/${vatSugg.id}/decision`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({
        decision: 'approved',
        comment: 'Same document retrieval workflow',
        mergedTopicName: 'Download VAT Invoice & Tax Statements',
      });
    expect(approveRes.status).toBe(200);
    const updatedVat = approveRes.body.suggestions.find((s) => s.id === vatSugg.id);
    expect(updatedVat.status).toBe('approved');
    expect(updatedVat.merged_cluster_id).toBeTruthy();

    // Original clusters remain preserved in DB with merge_status = 'merged_source'
    const origPdf = db.get('SELECT * FROM topic_clusters WHERE id = ?', [cVatPdf]);
    const origTax = db.get('SELECT * FROM topic_clusters WHERE id = ?', [cTaxStmt]);
    const merged = db.get('SELECT * FROM topic_clusters WHERE id = ?', [updatedVat.merged_cluster_id]);
    expect(origPdf.merge_status).toBe('merged_source');
    expect(origTax.merge_status).toBe('merged_source');
    expect(merged.merge_status).toBe('merged_target');
    expect(merged.topic_name).toBe('Download VAT Invoice & Tax Statements');
    expect(merged.ticket_frequency).toBe(2);

    // Reject mobile cross-OS merge -> keep separate
    const rejectRes = await request(app)
      .post(`/api/analysis/cluster-merges/${mobSugg.id}/decision`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({ decision: 'rejected', comment: 'Separate iOS & Android engineering owners' });
    expect(rejectRes.status).toBe(200);
    expect(db.get('SELECT merge_status FROM topic_clusters WHERE id = ?', [cIos]).merge_status).toBe('active');
    expect(db.get('SELECT merge_status FROM topic_clusters WHERE id = ?', [cAnd]).merge_status).toBe('active');
    db.close();
  });

  it('4. elevates confirmed policy contradictions above age-based suggestions and low-freq gaps via configurable floor & exposes conflicting titles', async () => {
    const dbPath = newDbPath();
    const { app, db, services } = createApp({
      SQLITE_DB_PATH: dbPath,
      NODE_ENV: 'test',
      AI_PROVIDER: 'mock',
      AI_FALLBACK_PROVIDER: 'none',
    });

    const reg = await request(app).post('/api/auth/register').send({
      email: 'contradict@example.com',
      password: 'Password123!',
    });
    const token = reg.body.accessToken;
    const ws = await request(app)
      .post('/api/workspaces')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Policy Conflict WS' });
    const wsId = ws.body.workspace.id;
    const userId = reg.body.user.id;

    // Configure contradictionPriorityFloor = 78 in Workspace Settings
    const wsPatch = await request(app)
      .patch(`/api/workspaces/${wsId}`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({ settings: { contradictionPriorityFloor: 78 } });
    expect(wsPatch.status).toBe(200);
    expect(wsPatch.body.workspace.settings.contradictionPriorityFloor).toBe(78);

    const runId = crypto.randomUUID();
    db.run(
      `INSERT INTO analysis_runs (id, workspace_id, triggered_by, status, ai_provider, model_name, embedding_model, similarity_threshold, priority_weights)
       VALUES (?, ?, ?, 'completed', 'mock', 'm', 'e', 0.78, '{}')`,
      [runId, wsId, userId]
    );

    const a1 = crypto.randomUUID();
    const a2 = crypto.randomUUID();
    const aOld = crypto.randomUUID();
    db.run(
      `INSERT INTO knowledge_articles (id, workspace_id, external_article_id, title, content, category, last_updated, status)
       VALUES (?, ?, 'KB-R1', 'Standard Refund Policy', '30 days refund', 'Billing', '2026-10-01', 'published'),
              (?, ?, 'KB-R2', 'Annual Refund Guidelines', '14 days refund', 'Billing', '2026-10-02', 'published'),
              (?, ?, 'KB-OLD', 'Legacy Archive Info', 'Old guide', 'Misc', '2023-01-01', 'published')`,
      [a1, wsId, a2, wsId, aOld, wsId]
    );

    const cHiId = crypto.randomUUID();
    db.run(
      `INSERT INTO topic_clusters (id, workspace_id, analysis_run_id, topic_name, topic_description, ticket_frequency)
       VALUES (?, ?, ?, 'Small Topic', 'desc', 10)`,
      [cHiId, wsId, runId]
    );

    const scorer = new PriorityScoringService(db);
    await scorer.scoreAndPersist({
      workspaceId: wsId,
      analysisRunId: runId,
      clusters: [{ id: cHiId, ticket_frequency: 10, tickets: [{ ticket_created_at: '2026-11-20T00:00:00Z' }] }],
      evaluatedMappings: [
        {
          cluster_id: cHiId,
          article_id: null,
          is_primary: true,
          coverage_status: 'MISSING',
          similarity_score: 0,
          explanation: 'missing',
          missing_information: ['doc'],
          supporting_evidence: [],
          model_confidence: 0.9,
        },
      ],
      maintenanceFindings: [
        {
          primaryArticle: { id: a2 },
          finding_type: 'evidence_backed_contradiction',
          article_ids: ['KB-R2', 'KB-R1'],
          summary: '14 days vs 30 days refund conflict',
          recommended_action: 'Align refund timeline',
          conflicting_passages: [
            { article_id: 'KB-R2', excerpt: '14 days refund' },
            { article_id: 'KB-R1', excerpt: '30 days refund' },
          ],
          confidence: 0.98,
          requires_human_review: true,
        },
        {
          primaryArticle: { id: aOld },
          finding_type: 'age_based_suggestion',
          article_ids: ['KB-OLD'],
          summary: 'Old last_updated date',
          recommended_action: 'Review article',
          conflicting_passages: [],
          confidence: 0.85,
          requires_human_review: true,
        },
      ],
      weights: { frequency: 0.5, severity: 0.3, recency: 0.2 },
      contradictionPriorityFloor: 78,
    });

    const maint = await request(app)
      .get(`/api/analysis/maintenance?runId=${runId}`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId);
    expect(maint.status).toBe(200);
    expect(maint.body.findings[0].maintenance_category).toBe('evidence_backed_contradiction');
    expect(maint.body.findings[0].priority_score).toBe(78);
    expect(maint.body.findings[0].is_contradiction).toBe(true);
    expect(maint.body.findings[0].conflicting_articles.map((a) => a.title)).toEqual([
      'Annual Refund Guidelines',
      'Standard Refund Policy',
    ]);
    expect(maint.body.findings[1].maintenance_category).toBe('age_based_suggestion');
    expect(maint.body.findings[1].priority_score).toBe(19);
    expect(services.orchestrator).toBeTruthy();
    db.close();
  });

  it('6. verifies idempotent SQLite migration compatibility on legacy pre-Phase-13 schemas', () => {
    const dbPath = newDbPath();
    const rawDb = new DatabaseSync(dbPath);
    // Simulate a legacy schema before Phase 13 columns exist
    rawDb.exec(`
      CREATE TABLE profiles (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, full_name TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
      CREATE TABLE workspaces (id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT UNIQUE NOT NULL, description TEXT, created_by TEXT NOT NULL, settings TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
      CREATE TABLE analysis_runs (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, triggered_by TEXT NOT NULL, status TEXT NOT NULL, ai_provider TEXT NOT NULL, model_name TEXT NOT NULL, embedding_model TEXT NOT NULL, similarity_threshold REAL NOT NULL, priority_weights TEXT NOT NULL, prompt_versions_snapshot TEXT NOT NULL DEFAULT '{}', dataset_fingerprint TEXT, ticket_count INTEGER NOT NULL DEFAULT 0, article_count INTEGER NOT NULL DEFAULT 0, error_message TEXT, started_at TEXT, completed_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
      CREATE TABLE topic_clusters (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, analysis_run_id TEXT NOT NULL, topic_name TEXT NOT NULL, topic_description TEXT NOT NULL, representative_questions TEXT NOT NULL DEFAULT '[]', relevant_keywords TEXT NOT NULL DEFAULT '[]', ticket_frequency INTEGER NOT NULL DEFAULT 0, confidence REAL NOT NULL DEFAULT 0, is_outlier_bucket INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')));
      CREATE TABLE knowledge_articles (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, external_article_id TEXT NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL, category TEXT NOT NULL, last_updated TEXT NOT NULL, status TEXT NOT NULL);
      CREATE TABLE article_mappings (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, analysis_run_id TEXT NOT NULL, cluster_id TEXT NOT NULL, article_id TEXT, similarity_score REAL NOT NULL DEFAULT 0, coverage_status TEXT NOT NULL, explanation TEXT NOT NULL, missing_information TEXT NOT NULL DEFAULT '[]', supporting_evidence TEXT NOT NULL DEFAULT '[]', model_confidence REAL NOT NULL DEFAULT 0, is_primary INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')));
      CREATE TABLE ai_execution_logs (id TEXT PRIMARY KEY, workspace_id TEXT, analysis_run_id TEXT, primary_provider TEXT NOT NULL, provider_name TEXT NOT NULL, model_name TEXT NOT NULL, prompt_key TEXT NOT NULL, prompt_version TEXT NOT NULL, stage_name TEXT NOT NULL, executed_at TEXT NOT NULL DEFAULT (datetime('now')), input_tokens INTEGER, output_tokens INTEGER, total_tokens INTEGER, latency_ms INTEGER NOT NULL DEFAULT 0, success INTEGER NOT NULL DEFAULT 0, fallback_activated INTEGER NOT NULL DEFAULT 0, error_code TEXT, error_message TEXT);
    `);

    rawDb.exec(`
      INSERT INTO profiles VALUES ('u1', 'legacy@test.local', 'hash', 'Legacy', '2026-12-13 05:00:00');
      INSERT INTO workspaces (id, name, slug, created_by) VALUES ('w1', 'Legacy WS', 'legacy-ws', 'u1');
      INSERT INTO analysis_runs (id, workspace_id, triggered_by, status, ai_provider, model_name, embedding_model, similarity_threshold, priority_weights, started_at, completed_at, created_at)
      VALUES ('run-legacy', 'w1', 'u1', 'completed', 'gemini', 'gemini-3-flash-preview', 'gemini-embedding-001', 0.78, '{}', '2026-12-13 06:00:00', '2026-12-13 06:05:00', '2026-12-13 05:50:00');
      INSERT INTO topic_clusters (id, workspace_id, analysis_run_id, topic_name, topic_description, ticket_frequency) VALUES ('c1', 'w1', 'run-legacy', 'Webhook 429', 'desc', 5);
      INSERT INTO article_mappings (id, workspace_id, analysis_run_id, cluster_id, article_id, similarity_score, coverage_status, explanation, is_primary) VALUES ('m1', 'w1', 'run-legacy', 'c1', NULL, 0.59, 'MISSING', 'No match', 1);
      INSERT INTO ai_execution_logs (id, workspace_id, analysis_run_id, primary_provider, provider_name, model_name, prompt_key, prompt_version, stage_name, executed_at, success, fallback_activated)
      VALUES ('l1', 'w1', 'run-legacy', 'gemini', 'gemini', 'gemini-3-flash-preview', 'topic_clustering', '1.0.0', 'cluster_topics', '2026-12-13 06:01:00', 0, 0),
             ('l2', 'w1', 'run-legacy', 'gemini', 'groq', 'qwen/qwen3.8-27b', 'topic_clustering', '1.0.0', 'cluster_topics', '2026-12-13 06:01:05', 1, 1);
    `);
    rawDb.close();

    // Opening with SqliteAdapter runs idempotent ALTER migrations + historical backfill non-destructively
    const migrated = new SqliteAdapter(dbPath);
    const run = migrated.get('SELECT * FROM analysis_runs WHERE id = ?', ['run-legacy']);
    expect(run.configured_primary_provider).toBe('gemini');
    expect(run.effective_provider).toBe('groq');
    expect(run.effective_model).toBe('qwen/qwen3.8-27b');
    expect(run.primary_success_count).toBe(0);
    expect(run.fallback_success_count).toBe(1);
    expect(run.failed_attempt_count).toBe(1);
    expect(run.fallback_used).toBe(1);

    const mapping = migrated.get('SELECT * FROM article_mappings WHERE id = ?', ['m1']);
    expect(mapping.relevance_tier).toBe('no_relevant_candidate');
    expect(mapping.original_ai_status).toBe('MISSING');

    const integrity = migrated.get('PRAGMA integrity_check;');
    expect(Object.values(integrity)[0]).toBe('ok');
    migrated.close();
  });
});
