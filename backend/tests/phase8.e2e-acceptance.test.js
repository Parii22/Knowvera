import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { requestApp as request } from './helpers/testRequest.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');
const tempFiles = [];

function createTestApp() {
  const dbPath = path.join(
    os.tmpdir(),
    `kgd-phase8-e2e-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`
  );
  tempFiles.push(dbPath);
  return createApp({
    SQLITE_DB_PATH: dbPath,
    NODE_ENV: 'test',
    AI_PROVIDER: 'mock',
    AI_FALLBACK_PROVIDER: 'none',
  });
}

afterEach(() => {
  while (tempFiles.length > 0) {
    const file = tempFiles.pop();
    for (const ext of ['', '-wal', '-shm']) {
      if (fs.existsSync(file + ext)) fs.unlinkSync(file + ext);
    }
  }
});

describe('Phase 8: Complete 18-Step End-to-End Acceptance Workflow on Demo Dataset', () => {
  it('executes the entire Case Study 179 workflow from login through repeat-ticket tracking and export', async () => {
    const { app, db, services } = createTestApp();

    // 1. User registers and logs in
    await request(app).post('/api/auth/register').send({
      email: 'e2e@example.com',
      password: 'Password123!',
      fullName: 'E2E Lead',
    });
    const loginRes = await request(app).post('/api/auth/login').send({
      email: 'e2e@example.com',
      password: 'Password123!',
    });
    expect(loginRes.status).toBe(200);
    const token = loginRes.body.accessToken;

    // 2. Creates & selects a workspace
    const wsRes = await request(app)
      .post('/api/workspaces')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'E2E Support Workspace' });
    expect(wsRes.status).toBe(201);
    const wsId = wsRes.body.workspace.id;

    // 3 & 5. Preview & upload 110-ticket CSV and see validation report + PII redaction
    const ticketsCsv = fs.readFileSync(path.join(rootDir, 'data/demo/demo_tickets_initial.csv'));
    const ticketPreview = await request(app)
      .post('/api/tickets/preview')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .attach('file', ticketsCsv, 'demo_tickets_initial.csv');
    expect(ticketPreview.status).toBe(200);
    expect(ticketPreview.body.totalRows).toBe(110);
    expect(ticketPreview.body.validCount).toBe(110);
    expect(ticketPreview.body.piiRedactedCount).toBeGreaterThanOrEqual(2);

    const ticketImport = await request(app)
      .post('/api/tickets/import')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .attach('file', ticketsCsv, 'demo_tickets_initial.csv');
    expect(ticketImport.status).toBe(201);
    expect(ticketImport.body.validCount).toBe(110);

    // 4. Upload 22-article KB dataset
    const articlesCsv = fs.readFileSync(path.join(rootDir, 'data/demo/demo_kb_articles.csv'));
    const articleImport = await request(app)
      .post('/api/articles/import')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .attach('file', articlesCsv, 'demo_kb_articles.csv');
    expect(articleImport.status).toBe(201);
    expect(articleImport.body.validCount).toBe(22);

    // 6. Run analysis
    const runRes = await request(app)
      .post('/api/analysis/runs')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({});
    expect(runRes.status).toBe(202);
    await services.orchestrator.waitForRun(runRes.body.run.id);

    const runDetail = await request(app)
      .get(`/api/analysis/runs/${runRes.body.run.id}`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId);
    expect(runDetail.body.run.status).toBe('completed');

    // 7. Tickets grouped into recurring topics
    const clustersRes = await request(app)
      .get('/api/analysis/clusters')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId);
    expect(clustersRes.body.clusters.length).toBeGreaterThanOrEqual(7);

    // 8 & 9. Articles mapped with COVERED, PARTIALLY_COVERED, MISSING
    const mappingsRes = await request(app)
      .get('/api/analysis/mappings')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId);
    const statuses = new Set(mappingsRes.body.mappings.map((m) => m.coverage_status));
    expect(statuses.has('COVERED')).toBe(true);
    expect(statuses.has('PARTIALLY_COVERED')).toBe(true);
    expect(statuses.has('MISSING')).toBe(true);

    // 10 & 11. Ranked list of knowledge gaps with evidence
    const gapsRes = await request(app)
      .get('/api/analysis/gaps')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId);
    const gaps = gapsRes.body.gaps;
    expect(gaps.length).toBeGreaterThanOrEqual(5);
    expect(gaps[0].priority_score).toBeGreaterThanOrEqual(gaps[1].priority_score);

    // 12. Review outdated and contradictory articles
    const maintRes = await request(app)
      .get('/api/analysis/maintenance')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId);
    expect(maintRes.body.findings.length).toBeGreaterThanOrEqual(3);
    expect(
      maintRes.body.findings.some((f) => f.maintenance_category === 'evidence_backed_contradiction')
    ).toBe(true);

    // 13. Approve a high-priority missing gap (Webhook 429 topic)
    const webhookGap = gaps.find(
      (g) =>
        g.coverage_status === 'MISSING' &&
        (g.topic_name || '').toLowerCase().includes('webhook')
    );
    expect(webhookGap).toBeTruthy();

    const reviewRes = await request(app)
      .post(`/api/reviews/gaps/${webhookGap.id}/decisions`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({ decision: 'approved', comments: 'High volume missing API guide.' });
    expect(reviewRes.status).toBe(201);

    // 14. Generate, edit, and approve article brief
    const briefRes = await request(app)
      .post('/api/briefs/generate')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({ knowledgeGapId: webhookGap.id });
    expect(briefRes.status).toBe(201);
    const briefId = briefRes.body.brief.id;

    await request(app)
      .patch(`/api/briefs/${briefId}`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({ title: 'Handling Webhook 429 Rate Limits & Retries' });

    await request(app)
      .post(`/api/briefs/${briefId}/decide`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({ decision: 'approved' });

    // 15. Record article as published on 2026-11-15
    const pubRes = await request(app)
      .post('/api/reviews/publications')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({
        briefId,
        publishedAt: '2026-11-15T00:00:00Z',
        notes: 'Published Webhook Rate Limit Documentation',
      });
    expect(pubRes.status).toBe(201);

    // 16. Import subsequent post-publication ticket dataset
    const postCsv = fs.readFileSync(
      path.join(rootDir, 'data/demo/demo_tickets_post_publication.csv')
    );
    const postImport = await request(app)
      .post('/api/tickets/import')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .attach('file', postCsv, 'demo_tickets_post_publication.csv');
    expect(postImport.status).toBe(201);
    expect(postImport.body.validCount).toBe(10);

    // 17. View before-and-after repeat-ticket trends
    const metricsRes = await request(app)
      .post('/api/metrics/compute')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({ windowDays: 30 });
    expect(metricsRes.status).toBe(200);
    const m = metricsRes.body.metrics[0];
    expect(m.before_count).toBe(17);
    expect(m.after_count).toBe(2);
    expect(m.reduction_percent).toBe(88.24);

    // 18. Export final gap report
    const exportRes = await request(app)
      .get('/api/analysis/gaps/export?format=csv')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId);
    expect(exportRes.status).toBe(200);
    expect(exportRes.text).toContain('priority_score');
    expect(exportRes.text.toLowerCase()).toContain('webhook');

    db.close();
  });
});
