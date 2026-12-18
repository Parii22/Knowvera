import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { computeWindowComparison } from '../src/services/metrics/RepeatTicketService.js';
import { requestApp as request } from './helpers/testRequest.js';

const tempFiles = [];

function createTestApp() {
  const dbPath = path.join(
    os.tmpdir(),
    `kgd-phase7-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`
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

describe('Phase 7: Repeat-Ticket Measurement & Performance Tracking', () => {
  it('computes percentage reduction accurately, handles zero-baseline, and flags incomplete windows', () => {
    const normal = computeWindowComparison({
      beforeCount: 10,
      afterCount: 4,
      isCompleteWindow: true,
    });
    expect(normal.absoluteChange).toBe(-6);
    expect(normal.reductionPercent).toBe(60);
    expect(normal.caveatNote).toContain('do not establish causal proof');

    const zeroBaseline = computeWindowComparison({
      beforeCount: 0,
      afterCount: 3,
      isCompleteWindow: true,
    });
    expect(zeroBaseline.reductionPercent).toBeNull();
    expect(zeroBaseline.absoluteChange).toBe(3);

    const incomplete = computeWindowComparison({
      beforeCount: 8,
      afterCount: 2,
      isCompleteWindow: false,
    });
    expect(incomplete.isCompleteWindow).toBe(false);
    expect(incomplete.caveatNote).toContain('incomplete');
  });

  it('associates subsequent post-publication tickets to the published topic cluster and measures reduction', async () => {
    const { app, db, services } = createTestApp();

    const reg = await request(app).post('/api/auth/register').send({
      email: 'perf7@example.com',
      password: 'Password123!',
      fullName: 'Perf Analyst',
    });
    const token = reg.body.accessToken;
    const ws = await request(app)
      .post('/api/workspaces')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Perf Tracking WS' });
    const wsId = ws.body.workspace.id;

    // 4 pre-publication tickets between Oct 10 and Oct 25
    await request(app)
      .post('/api/tickets/import')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({
        records: [
          { ticket_id: 'PRE-1', subject: 'Webhook API returning 429 rate limit errors', created_at: '2026-10-10T10:00:00Z' },
          { ticket_id: 'PRE-2', subject: 'How to handle 429 rate limit retry headers in webhook API', created_at: '2026-10-14T10:00:00Z' },
          { ticket_id: 'PRE-3', subject: 'API webhook endpoint throttled with 429 error', created_at: '2026-10-18T10:00:00Z' },
          { ticket_id: 'PRE-4', subject: 'Webhook 429 rate limit payload retry policy', created_at: '2026-10-22T10:00:00Z' },
        ],
      });

    const startRes = await request(app)
      .post('/api/analysis/runs')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({});
    await services.orchestrator.waitForRun(startRes.body.run.id);

    const gapsRes = await request(app)
      .get('/api/analysis/gaps')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId);
    const gapId = gapsRes.body.gaps[0].id;

    const briefRes = await request(app)
      .post('/api/briefs/generate')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({ knowledgeGapId: gapId });
    const briefId = briefRes.body.brief.id;

    await request(app)
      .post(`/api/briefs/${briefId}/decide`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({ decision: 'approved' });

    // Record publication on Nov 1, 2026
    await request(app)
      .post('/api/reviews/publications')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({
        briefId,
        publishedAt: '2026-11-01T00:00:00Z',
        notes: 'Published Webhook Rate Limit Guide',
      });

    // Import subsequent post-publication tickets (only 1 matching webhook 429 ticket + 1 unrelated ticket)
    await request(app)
      .post('/api/tickets/import')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({
        records: [
          { ticket_id: 'POST-1', subject: 'Webhook API 429 rate limit backoff question', created_at: '2026-11-10T10:00:00Z' },
          { ticket_id: 'POST-UNRELATED', subject: 'How do I change team member role permissions', created_at: '2026-11-12T10:00:00Z' },
        ],
      });

    const computeRes = await request(app)
      .post('/api/metrics/compute')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({ windowDays: 30 });
    expect(computeRes.status).toBe(200);
    expect(computeRes.body.metrics).toHaveLength(1);

    const m = computeRes.body.metrics[0];
    expect(m.before_count).toBe(4);
    expect(m.after_count).toBe(1);
    expect(m.absolute_change).toBe(-3);
    expect(m.reduction_percent).toBe(75);
    expect(m.caveat_note).toContain('do not establish causal proof');

    db.close();
  });
});
