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
    `kgd-phase3-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`
  );
  tempFiles.push(dbPath);
  return createApp({
    SQLITE_DB_PATH: dbPath,
    NODE_ENV: 'test',
    AI_PROVIDER: 'mock',
    AI_FALLBACK_PROVIDER: 'none',
  });
}

async function seedTicketsAndArticles(app) {
  const reg = await request(app).post('/api/auth/register').send({
    email: 'analyst@example.com',
    password: 'Password123!',
    fullName: 'Analyst',
  });
  const token = reg.body.accessToken;
  const ws = await request(app)
    .post('/api/workspaces')
    .set('Authorization', `Bearer ${token}`)
    .send({ name: 'Semantic Lab' });
  const workspaceId = ws.body.workspace.id;

  await request(app)
    .post('/api/tickets/import')
    .set('Authorization', `Bearer ${token}`)
    .set('X-Workspace-Id', workspaceId)
    .send({
      records: [
        {
          ticket_id: 'T1',
          subject: 'Cannot log in because 2FA authenticator code is rejected',
          category: 'Auth',
          created_at: '2026-11-01T10:00:00Z',
        },
        {
          ticket_id: 'T2',
          subject: 'Locked out after losing two-factor verification backup code',
          category: 'Auth',
          created_at: '2026-11-02T10:00:00Z',
        },
        {
          ticket_id: 'T3',
          subject: 'How do I download my VAT invoice PDF for billing receipt',
          category: 'Billing',
          created_at: '2026-11-03T10:00:00Z',
        },
        {
          ticket_id: 'T4',
          subject: 'Where can I find tax invoice statement PDF in billing',
          category: 'Billing',
          created_at: '2026-11-04T10:00:00Z',
        },
        {
          ticket_id: 'T5',
          subject: 'Webhook endpoint returning 429 API rate limit errors',
          category: 'API',
          created_at: '2026-11-05T10:00:00Z',
        },
      ],
    });

  await request(app)
    .post('/api/articles/import')
    .set('Authorization', `Bearer ${token}`)
    .set('X-Workspace-Id', workspaceId)
    .send({
      records: [
        {
          article_id: 'A1',
          title: 'Two-Factor Authentication Recovery Guide',
          content: 'Use backup verification codes to recover 2FA authenticator access.',
          category: 'Auth',
          last_updated: '2026-10-01T00:00:00Z',
          status: 'published',
        },
        {
          article_id: 'A2',
          title: 'Downloading Billing Invoices',
          content: 'Open Billing settings to download PDF receipts and VAT invoices.',
          category: 'Billing',
          last_updated: '2026-10-10T00:00:00Z',
          status: 'published',
        },
      ],
    });

  return { token, workspaceId };
}

afterEach(() => {
  while (tempFiles.length > 0) {
    const file = tempFiles.pop();
    for (const ext of ['', '-wal', '-shm']) {
      if (fs.existsSync(file + ext)) fs.unlinkSync(file + ext);
    }
  }
});

describe('Phase 3: Embeddings, Semantic Clustering, Candidate Mapping & Workflow Orchestration', () => {
  it('clusters related tickets semantically, preserves ticket links, retrieves candidate articles, and blocks duplicate runs', async () => {
    const { app, db, services } = createTestApp();
    const { token, workspaceId } = await seedTicketsAndArticles(app);

    const startRes = await request(app)
      .post('/api/analysis/runs')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId)
      .send({});
    expect(startRes.status).toBe(202);
    const runId = startRes.body.run.id;

    await services.orchestrator.waitForRun(runId);

    const detail = await request(app)
      .get(`/api/analysis/runs/${runId}`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId);
    expect(detail.status).toBe(200);
    expect(detail.body.run.status).toBe('completed');

    const clustersRes = await request(app)
      .get(`/api/analysis/clusters?runId=${runId}`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId);
    expect(clustersRes.status).toBe(200);
    const clusters = clustersRes.body.clusters;
    expect(clusters.length).toBeGreaterThanOrEqual(3);

    // Verify 2FA tickets grouped together and NOT merged with Billing or API
    const allTicketIdsAssigned = clusters.flatMap((c) => c.tickets.map((t) => t.external_ticket_id));
    expect(allTicketIdsAssigned.sort()).toEqual(['T1', 'T2', 'T3', 'T4', 'T5']);

    const tfaCluster = clusters.find((c) =>
      c.tickets.some((t) => t.external_ticket_id === 'T1')
    );
    expect(tfaCluster.tickets.map((t) => t.external_ticket_id).sort()).toEqual(['T1', 'T2']);
    expect(tfaCluster.mappings.length).toBeGreaterThan(0);
    expect(tfaCluster.mappings[0].external_article_id).toBe('A1');

    // Duplicate run on identical dataset rejected unless force=true
    const dupRes = await request(app)
      .post('/api/analysis/runs')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId)
      .send({});
    expect(dupRes.status).toBe(409);

    db.close();
  });

  it('handles malformed AI JSON and missing fields via retries, fails cleanly without fabricating, and allows safe retry', async () => {
    const { app, db, services } = createTestApp();
    const { token, workspaceId } = await seedTicketsAndArticles(app);

    // Inject 4 consecutive malformed/invalid responses (> maxRetries=2) so first cluster call fails
    services.aiProvider.enqueueMockResponse('not-valid-json{{{');
    services.aiProvider.enqueueMockResponse(JSON.stringify({ wrong_field: true }));
    services.aiProvider.enqueueMockResponse(JSON.stringify({ clusters: [{ topic_name: 'x' }] }));
    services.aiProvider.enqueueMockResponse('still-broken');

    const startRes = await request(app)
      .post('/api/analysis/runs')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId)
      .send({});
    expect(startRes.status).toBe(202);
    const runId = startRes.body.run.id;

    await services.orchestrator.waitForRun(runId);

    const failedDetail = await request(app)
      .get(`/api/analysis/runs/${runId}`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId);
    expect(failedDetail.body.run.status).toBe('failed');
    expect(failedDetail.body.run.error_message).toContain('after 3 attempts');
    const failedStage = failedDetail.body.run.stages.find((s) => s.stage_name === 'cluster_topics');
    expect(failedStage.status).toBe('failed');

    // Retry cleanly now that scripted failures are drained
    const retryRes = await request(app)
      .post(`/api/analysis/runs/${runId}/retry`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId);
    expect(retryRes.status).toBe(202);

    await services.orchestrator.waitForRun(runId);

    const recovered = await request(app)
      .get(`/api/analysis/runs/${runId}`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId);
    expect(recovered.body.run.status).toBe('completed');

    db.close();
  });

  it('resumes from failed stage on retry without repeating already completed stages', async () => {
    const dbPath = path.join(
      os.tmpdir(),
      `kgd-phase3-resume-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`
    );
    tempFiles.push(dbPath);

    let clusterCalls = 0;
    let coverageFailOnce = true;

    const flakyProvider = {
      providerName: 'custom-ai',
      modelName: 'custom-model',
      embeddingModel: 'mock-embedding-local',
      async embedTexts(texts) {
        const { MockAIProvider } = await import('../src/services/ai/MockAIProvider.js');
        return new MockAIProvider().embedTexts(texts);
      },
      async generateStructuredJSON({ promptKey, payload }) {
        const { MockAIProvider } = await import('../src/services/ai/MockAIProvider.js');
        if (promptKey === 'topic_clustering') {
          clusterCalls += 1;
        }
        if (promptKey === 'article_coverage' && coverageFailOnce) {
          coverageFailOnce = false;
          const e = new Error('503 Transient Outage');
          e.status = 503;
          throw e;
        }
        return new MockAIProvider().generateStructuredJSON({ promptKey, payload });
      },
    };

    const { app, db, services } = createApp({
      SQLITE_DB_PATH: dbPath,
      NODE_ENV: 'test',
      aiProvider: flakyProvider,
      AI_MAX_RETRIES: 0,
      AI_RETRY_BASE_DELAY_MS: 1,
    });

    const { token, workspaceId } = await seedTicketsAndArticles(app);

    const startRes = await request(app)
      .post('/api/analysis/runs')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId)
      .send({});
    expect(startRes.status).toBe(202);
    const runId = startRes.body.run.id;
    await services.orchestrator.waitForRun(runId);

    const afterFail = await request(app)
      .get(`/api/analysis/runs/${runId}`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId);
    expect(afterFail.body.run.status).toBe('failed');
    expect(
      afterFail.body.run.stages.find((s) => s.stage_name === 'cluster_topics').status
    ).toBe('completed');
    expect(
      afterFail.body.run.stages.find((s) => s.stage_name === 'evaluate_coverage').status
    ).toBe('failed');

    const callsBeforeRetry = clusterCalls;
    expect(callsBeforeRetry).toBeGreaterThan(0);

    const retryRes = await request(app)
      .post(`/api/analysis/runs/${runId}/retry`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId);
    expect(retryRes.status).toBe(202);
    await services.orchestrator.waitForRun(runId);

    const afterRetry = await request(app)
      .get(`/api/analysis/runs/${runId}`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId);
    expect(afterRetry.body.run.status).toBe('completed');
    expect(afterRetry.body.run.error_message).toBeNull();
    expect(afterRetry.body.run.stages.every((s) => s.status === 'completed')).toBe(true);
    // Completed cluster_topics stage must NOT be re-executed on retry
    expect(clusterCalls).toBe(callsBeforeRetry);

    db.close();
  });

  it('validates prompt schema independently via prompt test endpoint', async () => {
    const { app, db } = createTestApp();
    const { token, workspaceId } = await seedTicketsAndArticles(app);

    const testPrompt = await request(app)
      .post('/api/prompts/topic_clustering/test')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId)
      .send({
        payload: {
          tickets: [
            { ticket_id: 'X1', subject: 'Unable to reset forgotten password' },
            { ticket_id: 'X2', subject: 'Password reset link expired immediately' },
          ],
        },
      });
    expect(testPrompt.status).toBe(200);
    expect(testPrompt.body.data.clusters).toHaveLength(1);
    expect(testPrompt.body.data.clusters[0].frequency).toBe(2);

    db.close();
  });
});
