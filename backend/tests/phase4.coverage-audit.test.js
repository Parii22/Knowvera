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
    `kgd-phase4-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`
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

describe('Phase 4: Coverage Assessment, Contradictions & Staleness Audit', () => {
  it('classifies COVERED, PARTIALLY_COVERED, MISSING, and detects contradictions and age-based suggestions', async () => {
    const { app, db, services } = createTestApp();

    const reg = await request(app).post('/api/auth/register').send({
      email: 'qa4@example.com',
      password: 'Password123!',
      fullName: 'QA Phase4',
    });
    const token = reg.body.accessToken;
    const ws = await request(app)
      .post('/api/workspaces')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Coverage & Audit WS' });
    const wsId = ws.body.workspace.id;

    // Tickets spanning: (1) 2FA fully covered, (2) Billing VAT invoice partially covered (missing VAT details),
    // (3) Webhook 429 rate limit completely missing KB article
    await request(app)
      .post('/api/tickets/import')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({
        records: [
          {
            ticket_id: 'T-2FA-1',
            subject: 'Locked out of account when 2FA authenticator code is lost',
            created_at: '2026-11-10T10:00:00Z',
          },
          {
            ticket_id: 'T-2FA-2',
            subject: 'How to recover 2FA two-factor access with backup verification code',
            created_at: '2026-11-11T10:00:00Z',
          },
          {
            ticket_id: 'T-VAT-1',
            subject: 'How do I download VAT tax invoice PDF with company EIN',
            created_at: '2026-11-12T10:00:00Z',
          },
          {
            ticket_id: 'T-VAT-2',
            subject: 'Need VAT invoice PDF download for quarterly tax receipt',
            created_at: '2026-11-13T10:00:00Z',
          },
          {
            ticket_id: 'T-API-1',
            subject: 'Webhook endpoint returning 429 API rate limit errors on burst',
            created_at: '2026-11-14T10:00:00Z',
          },
          {
            ticket_id: 'T-API-2',
            subject: 'How to handle 429 rate limit retry headers in webhook API',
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
            article_id: 'KB-2FA',
            title: 'Recovering Two-Factor Authentication (2FA)',
            content:
              'If you are locked out of your 2FA authenticator, enter one of your saved backup verification codes to recover account access and reset your authenticator.',
            category: 'Auth',
            last_updated: '2026-10-01T00:00:00Z',
            status: 'published',
          },
          {
            article_id: 'KB-INV',
            title: 'Viewing Billing Statements',
            content:
              'You can view monthly billing statements inside Account Settings under Billing.',
            category: 'Billing',
            last_updated: '2024-01-05T00:00:00Z', // > 365 days old -> age_based_suggestion
            status: 'published',
          },
          {
            article_id: 'KB-REF-1',
            title: 'Standard Refund Policy',
            content: 'Customers are eligible for a full subscription refund within 30 days of purchase.',
            category: 'Refunds',
            last_updated: '2026-08-01T00:00:00Z',
            status: 'published',
          },
          {
            article_id: 'KB-REF-2',
            title: 'Annual Plan Refund Guidelines',
            content: 'Annual subscription refund requests must be submitted within 14 days of purchase.',
            category: 'Refunds',
            last_updated: '2026-09-01T00:00:00Z',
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

    const mappingsRes = await request(app)
      .get('/api/analysis/mappings')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId);
    expect(mappingsRes.status).toBe(200);
    const mappings = mappingsRes.body.mappings;

    const tfaMap = mappings.find((m) => m.external_article_id === 'KB-2FA' && m.is_primary);
    expect(tfaMap.coverage_status).toBe('COVERED');
    expect(tfaMap.supporting_evidence.length).toBeGreaterThan(0);

    const vatMap = mappings.find((m) => m.topic_name.toLowerCase().includes('invoice') || m.topic_name.toLowerCase().includes('vat'));
    expect(vatMap.coverage_status).toBe('PARTIALLY_COVERED');
    expect(vatMap.missing_information.length).toBeGreaterThan(0);

    const apiMap = mappings.find((m) => m.topic_name.toLowerCase().includes('webhook') || m.topic_name.toLowerCase().includes('rate') || m.topic_name.toLowerCase().includes('429'));
    expect(apiMap.coverage_status).toBe('MISSING');

    // Maintenance findings: age_based_suggestion for KB-INV & evidence_backed_contradiction for KB-REF-1 vs KB-REF-2
    const maintRes = await request(app)
      .get('/api/analysis/maintenance')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId);
    expect(maintRes.status).toBe(200);
    const findings = maintRes.body.findings;

    const ageFinding = findings.find(
      (f) => f.maintenance_category === 'age_based_suggestion' && f.external_article_id === 'KB-INV'
    );
    expect(ageFinding).toBeTruthy();

    const contradiction = findings.find(
      (f) => f.maintenance_category === 'evidence_backed_contradiction'
    );
    expect(contradiction).toBeTruthy();
    expect(contradiction.evidence.conflicting_passages.length).toBe(2);

    // Ensure articles were never modified or deleted by audit
    const articles = db.all('SELECT id FROM knowledge_articles WHERE workspace_id = ?', [wsId]);
    expect(articles).toHaveLength(4);

    db.close();
  });

  it('downgrades low-confidence or ungrounded COVERED claims to NEEDS_REVIEW', async () => {
    const { app, db, services } = createTestApp();

    const reg = await request(app).post('/api/auth/register').send({
      email: 'review@example.com',
      password: 'Password123!',
      fullName: 'Reviewer',
    });
    const token = reg.body.accessToken;
    const ws = await request(app)
      .post('/api/workspaces')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Guardrail WS' });
    const wsId = ws.body.workspace.id;

    await request(app)
      .post('/api/tickets/import')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({
        records: [
          {
            ticket_id: 'G1',
            subject: 'How do I configure SAML SSO login credentials',
            created_at: '2026-11-10T10:00:00Z',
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
            article_id: 'KB-SSO',
            title: 'SAML SSO Overview',
            content: 'Enterprise workspaces support SAML 2.0 single sign-on login.',
            category: 'Auth',
            last_updated: '2026-10-01T00:00:00Z',
            status: 'published',
          },
        ],
      });

    // Queue Prompt 1 normal, then Prompt 2 returning low-confidence COVERED with fabricated excerpt
    const normalCluster = await services.aiRunner.runPrompt({
      workspaceId: wsId,
      promptKey: 'topic_clustering',
      payload: {
        tickets: [{ ticket_id: 'G1', subject: 'How do I configure SAML SSO login credentials' }],
      },
    });
    services.aiProvider.enqueueMockResponse(JSON.stringify(normalCluster.data));
    services.aiProvider.enqueueMockResponse(
      JSON.stringify({
        coverage_status: 'COVERED',
        matched_articles: [
          {
            article_id: 'KB-SSO',
            relevance: 'relevant',
            covers_intent: true,
            notes: 'Looks similar',
          },
        ],
        explanation: 'Low confidence match.',
        supporting_evidence: [
          { article_id: 'KB-SSO', excerpt: 'THIS EXCERPT DOES NOT EXIST IN THE ARTICLE' },
        ],
        missing_information: [],
        confidence: 0.45,
      })
    );

    const startRes = await request(app)
      .post('/api/analysis/runs')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({});
    await services.orchestrator.waitForRun(startRes.body.run.id);

    const mappingsRes = await request(app)
      .get('/api/analysis/mappings')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId);

    expect(mappingsRes.body.mappings[0].coverage_status).toBe('NEEDS_REVIEW');
    expect(mappingsRes.body.mappings[0].supporting_evidence).toEqual([]);

    db.close();
  });
});
