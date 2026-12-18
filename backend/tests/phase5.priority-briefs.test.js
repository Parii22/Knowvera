import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { calculatePriorityComponents } from '../src/services/analysis/PriorityScoringService.js';
import { requestApp as request } from './helpers/testRequest.js';

const tempFiles = [];

function createTestApp() {
  const dbPath = path.join(
    os.tmpdir(),
    `kgd-phase5-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`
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

describe('Phase 5: Priority Ranking, Gap Reports, Dashboard & Grounded Briefs', () => {
  it('computes reproducible priority score formula with configurable weights', () => {
    const res = calculatePriorityComponents({
      frequencyCount: 5,
      maxFrequencyCount: 10,
      severityScore: 100,
      recencyScore: 80,
      weights: { frequency: 0.5, severity: 0.3, recency: 0.2 },
    });
    // 0.5*50 + 0.3*100 + 0.2*80 = 25 + 30 + 16 = 71
    expect(res.frequencyScore).toBe(50);
    expect(res.severityScore).toBe(100);
    expect(res.recencyScore).toBe(80);
    expect(res.priorityScore).toBe(71);
    expect(res.reason).toContain('71/100');
  });

  it('ranks gaps, exports CSV/MD/JSON, generates grounded draft briefs, and updates dashboard', async () => {
    const { app, db, services } = createTestApp();

    const reg = await request(app).post('/api/auth/register').send({
      email: 'pm5@example.com',
      password: 'Password123!',
      fullName: 'Product Ops',
    });
    const token = reg.body.accessToken;
    const ws = await request(app)
      .post('/api/workspaces')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Priority & Briefs WS' });
    const wsId = ws.body.workspace.id;

    // 4 webhook missing tickets (high frequency, recent) + 2 billing partial tickets
    await request(app)
      .post('/api/tickets/import')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({
        records: [
          { ticket_id: 'W1', subject: 'Webhook API returning 429 rate limit errors', created_at: '2026-11-20T10:00:00Z' },
          { ticket_id: 'W2', subject: 'How to handle 429 rate limit retry headers in webhook API', created_at: '2026-11-21T10:00:00Z' },
          { ticket_id: 'W3', subject: 'API webhook endpoint throttled with 429 error', created_at: '2026-11-22T10:00:00Z' },
          { ticket_id: 'W4', subject: 'Webhook 429 rate limit payload retry policy', created_at: '2026-11-23T10:00:00Z' },
          { ticket_id: 'B1', subject: 'How to download VAT tax invoice PDF receipt', created_at: '2026-10-01T10:00:00Z' },
          { ticket_id: 'B2', subject: 'Need VAT invoice PDF with company EIN number', created_at: '2026-10-02T10:00:00Z' },
        ],
      });

    await request(app)
      .post('/api/articles/import')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({
        records: [
          {
            article_id: 'KB-BILL',
            title: 'Viewing Billing Statements',
            content: 'View your monthly billing statements under Account Settings > Billing.',
            category: 'Billing',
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
    await services.orchestrator.waitForRun(startRes.body.run.id);

    // Dashboard reflects exact DB counts
    const dash = await request(app)
      .get('/api/analysis/dashboard')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId);
    expect(dash.status).toBe(200);
    expect(dash.body.ticketCount).toBe(6);
    expect(dash.body.articleCount).toBe(1);
    expect(dash.body.topGaps.length).toBeGreaterThanOrEqual(2);

    // Gaps ranked descending by priority_score: missing high-freq Webhook topic should rank #1
    const gapsRes = await request(app)
      .get('/api/analysis/gaps')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId);
    expect(gapsRes.status).toBe(200);
    const gaps = gapsRes.body.gaps;
    expect(gaps[0].priority_score).toBeGreaterThanOrEqual(gaps[1].priority_score);
    expect(gaps[0].coverage_status).toBe('MISSING');

    const partialGap = gaps.find((g) => g.coverage_status === 'PARTIALLY_COVERED');
    expect(partialGap).toBeTruthy();

    // Generate brief for missing gap & partial gap
    const missingBrief = await request(app)
      .post('/api/briefs/generate')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({ knowledgeGapId: gaps[0].id });
    expect(missingBrief.status).toBe(201);
    expect(missingBrief.body.brief.status).toBe('draft');
    expect(missingBrief.body.brief.brief_type).toBe('new_article');
    expect(JSON.stringify(missingBrief.body.brief)).toContain('NEEDS_HUMAN_INPUT');

    const partialBrief = await request(app)
      .post('/api/briefs/generate')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({ knowledgeGapId: partialGap.id });
    expect(partialBrief.status).toBe(201);
    expect(partialBrief.body.brief.brief_type).toBe('update_existing');

    // Edit & approve brief
    const edited = await request(app)
      .patch(`/api/briefs/${missingBrief.body.brief.id}`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({ content_owner: 'api-docs@example.com' });
    expect(edited.status).toBe(200);
    expect(edited.body.brief.content_owner).toBe('api-docs@example.com');

    const approved = await request(app)
      .post(`/api/briefs/${missingBrief.body.brief.id}/decide`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({ decision: 'approved' });
    expect(approved.status).toBe(200);
    expect(approved.body.brief.status).toBe('approved');

    // Export gap report in CSV & MD
    const csvExp = await request(app)
      .get('/api/analysis/gaps/export?format=csv')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId);
    expect(csvExp.status).toBe(200);
    expect(csvExp.text).toContain('priority_score');

    const mdExp = await request(app)
      .get('/api/analysis/gaps/export?format=markdown')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId);
    expect(mdExp.status).toBe(200);
    expect(mdExp.text).toContain('# Knowledge Gap Report');

    db.close();
  });
});
