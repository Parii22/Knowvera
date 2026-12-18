import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { requestApp as request } from './helpers/testRequest.js';

const tempFiles = [];

function createTestApp() {
  const dbPath = path.join(
    os.tmpdir(),
    `kgd-phase6-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`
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

describe('Phase 6: Human Validation, Audit Trail & Publication Gating', () => {
  it('preserves AI classification separately from human override, records audit history, and enforces approval before publication', async () => {
    const { app, db, services } = createTestApp();

    const reg = await request(app).post('/api/auth/register').send({
      email: 'reviewer6@example.com',
      password: 'Password123!',
      fullName: 'Lead Reviewer',
    });
    const token = reg.body.accessToken;
    const ws = await request(app)
      .post('/api/workspaces')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Review Lab' });
    const wsId = ws.body.workspace.id;

    await request(app)
      .post('/api/tickets/import')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({
        records: [
          {
            ticket_id: 'R1',
            subject: 'Webhook endpoint returning 429 API rate limit errors',
            created_at: '2026-11-01T10:00:00Z',
          },
          {
            ticket_id: 'R2',
            subject: 'How to handle 429 rate limit retry headers in webhook API',
            created_at: '2026-11-02T10:00:00Z',
          },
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

    // Reclassify from MISSING -> PARTIALLY_COVERED, then approve
    const reclass = await request(app)
      .post(`/api/reviews/gaps/${gapId}/decisions`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({
        decision: 'reclassified',
        updatedClassification: 'PARTIALLY_COVERED',
        comments: 'Developer docs exist internally; needs customer-facing update.',
      });
    expect(reclass.status).toBe(201);
    expect(reclass.body.gap.coverage_status).toBe('MISSING'); // AI decision preserved!
    expect(reclass.body.gap.human_classification).toBe('PARTIALLY_COVERED');
    expect(reclass.body.gap.review_status).toBe('reclassified');

    const approve = await request(app)
      .post(`/api/reviews/gaps/${gapId}/decisions`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({
        decision: 'approved',
        comments: 'Confirmed priority gap.',
      });
    expect(approve.status).toBe(201);
    expect(approve.body.gap.decisions).toHaveLength(2);

    // Generate draft brief -> cannot publish before approval!
    const briefRes = await request(app)
      .post('/api/briefs/generate')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({ knowledgeGapId: gapId });
    const briefId = briefRes.body.brief.id;

    const blockedPub = await request(app)
      .post('/api/reviews/publications')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({ briefId });
    expect(blockedPub.status).toBe(400);

    // Approve brief, then publish
    await request(app)
      .post(`/api/briefs/${briefId}/decide`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({ decision: 'approved' });

    const pub = await request(app)
      .post('/api/reviews/publications')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({
        briefId,
        publishedAt: '2026-11-10T00:00:00Z',
        notes: 'Published to Help Center',
      });
    expect(pub.status).toBe(201);
    expect(pub.body.publication.cluster_id).toBeTruthy();

    const pubsList = await request(app)
      .get('/api/reviews/publications')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId);
    expect(pubsList.body.publications).toHaveLength(1);

    db.close();
  });
});
