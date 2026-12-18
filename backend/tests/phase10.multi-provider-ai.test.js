import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { GeminiProvider } from '../src/services/ai/GeminiProvider.js';
import { GroqProvider } from '../src/services/ai/GroqProvider.js';
import { AIProviderManager } from '../src/services/ai/AIProviderManager.js';
import { MockAIProvider } from '../src/services/ai/MockAIProvider.js';
import { SqliteVectorStore, computeCentroid } from '../src/services/vector/VectorStore.js';
import { SqliteAdapter } from '../src/db/sqlite/SqliteAdapter.js';
import { requestApp as request } from './helpers/testRequest.js';

const tempFiles = [];

function newDbPath() {
  const dbPath = path.join(
    os.tmpdir(),
    `kgd-phase10-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`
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

function createFakeGeminiClient(generateFn, embedFn = null) {
  return {
    models: {
      generateContent: generateFn,
      embedContent:
        embedFn ||
        (async ({ contents }) => {
          const mock = new MockAIProvider();
          const [vec] = await mock.embedTexts([String(contents)]);
          return { embedding: { values: vec } };
        }),
    },
  };
}

function createFakeGroqFetch(handler) {
  return async (url, init) => handler(url, JSON.parse(init.body));
}

describe('Phase 10: Two-Provider AI Orchestration (Gemini Primary + Groq Automatic Fallback)', () => {
  it('1. Gemini succeeds and records token usage, latency, and model metadata in ai_execution_logs', async () => {
    const dbPath = newDbPath();
    const gemini = new GeminiProvider({
      apiKey: 'fake-gemini-key',
      model: 'gemini-2.5-flash',
      client: createFakeGeminiClient(async () => ({
        text: JSON.stringify({
          clusters: [
            {
              topic_name: 'Password Reset Failures',
              topic_description: 'Users unable to reset expired passwords.',
              representative_questions: ['Password reset link expired'],
              ticket_ids: ['T-1'],
              frequency: 1,
              confidence: 0.91,
              relevant_keywords: ['password', 'reset'],
            },
          ],
          ambiguous_ticket_ids: [],
        }),
        usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 65, totalTokenCount: 185 },
      })),
    });

    const groq = new GroqProvider({
      apiKey: 'fake-groq-key',
      model: 'llama-3.3-70b-versatile',
      fetchImpl: createFakeGroqFetch(async () => {
        throw new Error('Groq should not be called when Gemini succeeds');
      }),
    });

    const { app, db } = createApp({
      SQLITE_DB_PATH: dbPath,
      NODE_ENV: 'test',
      aiProvider: gemini,
      fallbackAiProvider: groq,
      AI_MAX_RETRIES: 1,
      AI_RETRY_BASE_DELAY_MS: 5,
    });

    const reg = await request(app).post('/api/auth/register').send({
      email: 'p10-1@example.com',
      password: 'Password123!',
    });
    const token = reg.body.accessToken;
    const ws = await request(app)
      .post('/api/workspaces')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Gemini Primary WS' });
    const wsId = ws.body.workspace.id;

    const res = await request(app)
      .post('/api/prompts/topic_clustering/test')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({ payload: { tickets: [{ ticket_id: 'T-1', subject: 'Password reset link expired' }] } });

    expect(res.status).toBe(200);
    expect(res.body.providerName).toBe('gemini');
    expect(res.body.fallbackActivated).toBe(false);
    expect(res.body.usage.totalTokens).toBe(185);

    const health = await request(app)
      .get('/api/analysis/ai-health')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId);
    expect(health.status).toBe(200);
    expect(health.body.recentLogs).toHaveLength(1);
    expect(health.body.recentLogs[0].provider_name).toBe('gemini');
    expect(health.body.recentLogs[0].input_tokens).toBe(120);
    expect(health.body.recentLogs[0].output_tokens).toBe(65);
    expect(health.body.recentLogs[0].fallback_activated).toBe(false);
    db.close();
  });

  it('2 & 5. Gemini HTTP 429 triggers controlled retries then falls back to Groq cleanly', async () => {
    let geminiCalls = 0;
    const gemini = new GeminiProvider({
      apiKey: 'fake',
      model: 'gemini-2.5-flash',
      client: createFakeGeminiClient(async () => {
        geminiCalls += 1;
        const err = new Error('429 RESOURCE_EXHAUSTED');
        err.status = 429;
        throw err;
      }),
    });

    let groqCalls = 0;
    const groq = new GroqProvider({
      apiKey: 'fake-groq',
      model: 'llama-3.3-70b-versatile',
      fetchImpl: createFakeGroqFetch(async () => {
        groqCalls += 1;
        return {
          ok: true,
          json: async () => ({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    coverage_status: 'MISSING',
                    matched_articles: [],
                    explanation: 'No matching KB article supplied.',
                    supporting_evidence: [],
                    missing_information: ['Add webhook retry docs'],
                    confidence: 0.9,
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 90, completion_tokens: 40, total_tokens: 130 },
          }),
        };
      }),
    });

    const { app, db } = createApp({
      SQLITE_DB_PATH: newDbPath(),
      NODE_ENV: 'test',
      aiProvider: gemini,
      fallbackAiProvider: groq,
      AI_MAX_RETRIES: 2,
      AI_RETRY_BASE_DELAY_MS: 5,
    });

    const reg = await request(app).post('/api/auth/register').send({
      email: 'p10-429@example.com',
      password: 'Password123!',
    });
    const token = reg.body.accessToken;
    const ws = await request(app)
      .post('/api/workspaces')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: '429 Fallback WS' });
    const wsId = ws.body.workspace.id;

    const res = await request(app)
      .post('/api/prompts/article_coverage/test')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({ payload: { topic: { topic_name: 'Webhook 429' }, candidate_articles: [] } });

    expect(res.status).toBe(200);
    expect(geminiCalls).toBe(3); // 1 initial + 2 retries
    expect(groqCalls).toBe(1);
    expect(res.body.providerName).toBe('groq');
    expect(res.body.fallbackActivated).toBe(true);
    expect(res.body.data.coverage_status).toBe('MISSING');

    const logs = db.all('SELECT * FROM ai_execution_logs WHERE workspace_id = ?', [wsId]);
    expect(logs.filter((l) => l.provider_name === 'gemini' && l.success === 0)).toHaveLength(3);
    expect(
      logs.filter((l) => l.provider_name === 'groq' && l.success === 1 && l.fallback_activated === 1)
    ).toHaveLength(1);
    db.close();
  });

  it('3. Gemini timeout triggers fallback to Groq', async () => {
    const gemini = new GeminiProvider({
      apiKey: 'fake',
      model: 'gemini-2.5-flash',
      timeoutMs: 25,
      client: createFakeGeminiClient(
        () => new Promise((resolve) => setTimeout(() => resolve({ text: '{}' }), 200))
      ),
    });

    const groq = new GroqProvider({
      apiKey: 'fake-groq',
      model: 'llama-3.3-70b-versatile',
      fetchImpl: createFakeGroqFetch(async () => ({
        ok: true,
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({ findings: [] }) } }],
          usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 },
        }),
      })),
    });

    const manager = new AIProviderManager({
      primaryProvider: gemini,
      fallbackProvider: groq,
      maxRetries: 0,
      retryBaseDelayMs: 5,
      timeoutMs: 25,
    });

    const { PromptService } = await import('../src/services/prompts/PromptService.js');
    const { SqliteAdapter } = await import('../src/db/sqlite/SqliteAdapter.js');
    const { AuditService } = await import('../src/services/audit/AuditService.js');
    const db = new SqliteAdapter(':memory:');
    const promptService = new PromptService({ db, auditService: new AuditService(db) });
    const prompt = promptService.getActivePrompt({
      workspaceId: null,
      promptKey: 'contradiction_staleness',
    });

    const out = await manager.executeStructuredPrompt({
      prompt,
      userPrompt: 'test',
      payload: {},
    });
    expect(out.providerName).toBe('groq');
    expect(out.fallbackActivated).toBe(true);
    db.close();
  });

  it('4. Repeated malformed JSON from Gemini falls back to Groq cleanly', async () => {
    const gemini = new GeminiProvider({
      apiKey: 'fake',
      model: 'gemini-2.5-flash',
      client: createFakeGeminiClient(async () => ({ text: 'not-json-at-all' })),
    });

    const groq = new GroqProvider({
      apiKey: 'fake-groq',
      model: 'llama-3.3-70b-versatile',
      fetchImpl: createFakeGroqFetch(async () => ({
        ok: true,
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  clusters: [
                    {
                      topic_name: 'Billing VAT',
                      topic_description: 'VAT invoice download requests.',
                      representative_questions: ['Download VAT PDF'],
                      ticket_ids: ['T1'],
                      frequency: 1,
                      confidence: 0.85,
                      relevant_keywords: ['vat'],
                    },
                  ],
                  ambiguous_ticket_ids: [],
                }),
              },
            },
          ],
        }),
      })),
    });

    const manager = new AIProviderManager({
      primaryProvider: gemini,
      fallbackProvider: groq,
      maxRetries: 1,
      retryBaseDelayMs: 1,
    });

    const { PromptService } = await import('../src/services/prompts/PromptService.js');
    const { SqliteAdapter } = await import('../src/db/sqlite/SqliteAdapter.js');
    const { AuditService } = await import('../src/services/audit/AuditService.js');
    const db = new SqliteAdapter(':memory:');
    const promptService = new PromptService({ db, auditService: new AuditService(db) });
    const prompt = promptService.getActivePrompt({
      workspaceId: null,
      promptKey: 'topic_clustering',
    });

    const out = await manager.executeStructuredPrompt({ prompt, userPrompt: 'x', payload: {} });
    expect(out.providerName).toBe('groq');
    expect(out.fallbackActivated).toBe(true);
    expect(out.data.clusters[0].topic_name).toBe('Billing VAT');
    db.close();
  });

  it('6. Groq failure & both providers unavailable reject cleanly without fabricating results or substituting MockAI', async () => {
    const gemini = new GeminiProvider({
      apiKey: 'fake',
      model: 'gemini-2.5-flash',
      client: createFakeGeminiClient(async () => {
        const e = new Error('503 Unavailable');
        e.status = 503;
        throw e;
      }),
    });
    const groq = new GroqProvider({
      apiKey: 'fake-groq',
      model: 'llama-3.3-70b-versatile',
      fetchImpl: createFakeGroqFetch(async () => ({
        ok: false,
        status: 500,
        json: async () => ({ error: { message: 'Groq internal error' } }),
      })),
    });

    const manager = new AIProviderManager({
      primaryProvider: gemini,
      fallbackProvider: groq,
      maxRetries: 1,
      retryBaseDelayMs: 1,
    });

    const { PromptService } = await import('../src/services/prompts/PromptService.js');
    const { SqliteAdapter } = await import('../src/db/sqlite/SqliteAdapter.js');
    const { AuditService } = await import('../src/services/audit/AuditService.js');
    const db = new SqliteAdapter(':memory:');
    const promptService = new PromptService({ db, auditService: new AuditService(db) });
    const prompt = promptService.getActivePrompt({
      workspaceId: null,
      promptKey: 'topic_clustering',
    });

    await expect(
      manager.executeStructuredPrompt({ prompt, userPrompt: 'x', payload: {} })
    ).rejects.toThrow('failed on both primary (gemini');
    db.close();
  });

  it('7. Invalid user input (HTTP 400) or safety refusal does NOT trigger fallback', async () => {
    let groqCalled = 0;
    const gemini = new GeminiProvider({
      apiKey: 'fake',
      model: 'gemini-2.5-flash',
      client: createFakeGeminiClient(async () => {
        const e = new Error('Invalid argument: payload malformed');
        e.status = 400;
        throw e;
      }),
    });
    const groq = new GroqProvider({
      apiKey: 'fake-groq',
      model: 'llama-3.3-70b-versatile',
      fetchImpl: createFakeGroqFetch(async () => {
        groqCalled += 1;
        return { ok: true, json: async () => ({}) };
      }),
    });

    const manager = new AIProviderManager({
      primaryProvider: gemini,
      fallbackProvider: groq,
      maxRetries: 2,
      retryBaseDelayMs: 1,
    });

    const { PromptService } = await import('../src/services/prompts/PromptService.js');
    const { SqliteAdapter } = await import('../src/db/sqlite/SqliteAdapter.js');
    const { AuditService } = await import('../src/services/audit/AuditService.js');
    const db = new SqliteAdapter(':memory:');
    const promptService = new PromptService({ db, auditService: new AuditService(db) });
    const prompt = promptService.getActivePrompt({
      workspaceId: null,
      promptKey: 'topic_clustering',
    });

    await expect(
      manager.executeStructuredPrompt({ prompt, userPrompt: 'x', payload: {} })
    ).rejects.toThrow('validation error');
    expect(groqCalled).toBe(0);
    db.close();
  });

  it('8, 9 & 10. Groq supports all 4 AI tasks with consistent schemas and persists full pipeline + brief when Gemini fails', async () => {
    const gemini = new GeminiProvider({
      apiKey: 'fake',
      model: 'gemini-2.5-flash',
      client: createFakeGeminiClient(async () => {
        const e = new Error('503 Service Unavailable');
        e.status = 503;
        throw e;
      }),
    });

    const mockOracle = new MockAIProvider();
    const groq = new GroqProvider({
      apiKey: 'fake-groq',
      model: 'llama-3.3-70b-versatile',
      fetchImpl: createFakeGroqFetch(async (_url, body) => {
        const userMsg = body.messages[1].content;
        const jsonPart = userMsg.split('Input JSON:\n')[1] || '{}';
        const payload = JSON.parse(jsonPart);
        let promptKey = 'article_brief';
        if (payload.tickets) promptKey = 'topic_clustering';
        else if (payload.candidate_articles !== undefined) promptKey = 'article_coverage';
        else if (payload.articles) promptKey = 'contradiction_staleness';

        const outText = await mockOracle.generateStructuredJSON({ promptKey, payload });
        return {
          ok: true,
          json: async () => ({
            choices: [{ message: { content: outText } }],
            usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
          }),
        };
      }),
    });

    const { app, db, services } = createApp({
      SQLITE_DB_PATH: newDbPath(),
      NODE_ENV: 'test',
      aiProvider: gemini,
      fallbackAiProvider: groq,
      AI_MAX_RETRIES: 0,
      AI_RETRY_BASE_DELAY_MS: 1,
      AI_CIRCUIT_BREAKER_THRESHOLD: 2,
      AI_CIRCUIT_BREAKER_COOLDOWN_MS: 60000,
    });

    const reg = await request(app).post('/api/auth/register').send({
      email: 'p10-pipe@example.com',
      password: 'Password123!',
    });
    const token = reg.body.accessToken;
    const ws = await request(app)
      .post('/api/workspaces')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Fallback Pipeline WS' });
    const wsId = ws.body.workspace.id;

    await request(app)
      .post('/api/tickets/import')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({
        records: [
          {
            ticket_id: 'FB-1',
            subject: 'Webhook endpoint returning 429 API rate limit errors',
            created_at: '2026-11-10T10:00:00Z',
          },
          {
            ticket_id: 'FB-2',
            subject: 'How to handle 429 rate limit retry headers in webhook API',
            created_at: '2026-11-11T10:00:00Z',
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
            article_id: 'KB-AUTH',
            title: 'API Authentication',
            content: 'Use Bearer token headers for API auth.',
            category: 'API',
            last_updated: '2026-10-01T00:00:00Z',
            status: 'published',
          },
        ],
      });

    const runRes = await request(app)
      .post('/api/analysis/runs')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({});
    expect(runRes.status).toBe(202);
    await services.orchestrator.waitForRun(runRes.body.run.id);

    const gaps = await request(app)
      .get('/api/analysis/gaps')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId);
    expect(gaps.body.gaps.length).toBeGreaterThanOrEqual(1);

    // Task 4 (Article Brief Generation) via Groq fallback
    const briefRes = await request(app)
      .post('/api/briefs/generate')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId)
      .send({ knowledgeGapId: gaps.body.gaps[0].id });
    expect(briefRes.status).toBe(201);
    expect(briefRes.body.brief.status).toBe('draft');

    const health = await request(app)
      .get('/api/analysis/ai-health')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', wsId);
    const geminiHealth = health.body.providers.find((p) => p.provider === 'gemini');
    const groqHealth = health.body.providers.find((p) => p.provider === 'groq');
    expect(geminiHealth.circuitState).toBe('open');
    expect(groqHealth.totalSuccesses).toBeGreaterThanOrEqual(4); // clustering, coverage, audit, brief

    db.close();
  });

  it('11. Isolates embeddings by model_name, recomputes mismatched dimensions, and rejects mixed centroids', async () => {
    const db = new SqliteAdapter(':memory:');
    const vectorStore = new SqliteVectorStore(db);

    const wsId = 'ws-vec-1';
    db.run('INSERT INTO profiles (id, email) VALUES (?, ?)', ['u1', 'vec@example.com']);
    db.run('INSERT INTO workspaces (id, name, slug, created_by) VALUES (?, ?, ?, ?)', [
      wsId,
      'Vec WS',
      'vec-ws',
      'u1',
    ]);
    db.run(
      `INSERT INTO support_tickets (id, workspace_id, external_ticket_id, subject_redacted, subject_normalized, ticket_created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      ['t1', wsId, 'T-1', 'Cannot reset password', 'cannot reset password', '2026-11-01T00:00:00Z']
    );

    const modelA = new MockAIProvider({ embeddingModel: 'mock-128' });
    const mapA = await vectorStore.ensureTicketEmbeddings({
      workspaceId: wsId,
      tickets: [{ id: 't1', subject_redacted: 'Cannot reset password' }],
      aiProvider: modelA,
    });
    expect(mapA.get('t1')).toHaveLength(128);

    // Switch to a different embedding model with 32 dimensions -> recomputes without mixing
    const modelB = {
      embeddingModel: 'custom-32',
      async embedTexts(texts) {
        return texts.map(() => new Array(32).fill(0.17677));
      },
    };
    const mapB = await vectorStore.ensureTicketEmbeddings({
      workspaceId: wsId,
      tickets: [{ id: 't1', subject_redacted: 'Cannot reset password' }],
      aiProvider: modelB,
    });
    expect(mapB.get('t1')).toHaveLength(32);

    // Corrupted/mismatched cached vector under same model_name is recomputed automatically
    db.run('UPDATE ticket_embeddings SET embedding = ? WHERE ticket_id = ? AND model_name = ?', [
      JSON.stringify([0.5, 0.5]),
      't1',
      'mock-128',
    ]);
    db.run(
      `INSERT INTO support_tickets (id, workspace_id, external_ticket_id, subject_redacted, subject_normalized, ticket_created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      ['t2', wsId, 'T-2', 'Billing VAT invoice', 'billing vat invoice', '2026-11-02T00:00:00Z']
    );
    const mapRecomputed = await vectorStore.ensureTicketEmbeddings({
      workspaceId: wsId,
      tickets: [
        { id: 't1', subject_redacted: 'Cannot reset password' },
        { id: 't2', subject_redacted: 'Billing VAT invoice' },
      ],
      aiProvider: modelA,
    });
    expect(mapRecomputed.get('t1')).toHaveLength(128);
    expect(mapRecomputed.get('t2')).toHaveLength(128);

    // Direct centroid computation with mismatched dimensions must throw
    expect(() => computeCentroid([new Array(128).fill(0.1), new Array(32).fill(0.1)])).toThrow(
      'Embedding dimension mismatch'
    );

    db.close();
  });

  it('12. Preserves network cause codes, separates API_KEY_INVALID from validation_error, and parses <think>-prefixed JSON', async () => {
    const { classifyHttpOrProviderError } = await import('../src/services/ai/AIProviderError.js');

    const fetchErr = new TypeError('fetch failed');
    fetchErr.cause = Object.assign(new Error('connect EPERM 1.2.3.4:443'), { code: 'EPERM' });
    const classifiedNet = classifyHttpOrProviderError(fetchErr, 'gemini');
    expect(classifiedNet.category).toBe('network_error');
    expect(classifiedNet.message).toContain('EPERM');
    expect(classifiedNet.fallbackEligible).toBe(true);

    const badKeyErr = new Error('API key not valid. Please pass a valid API key. (API_KEY_INVALID)');
    badKeyErr.status = 400;
    const classifiedAuth = classifyHttpOrProviderError(badKeyErr, 'gemini');
    expect(classifiedAuth.category).toBe('auth_error');
    expect(classifiedAuth.retryable).toBe(false);
    expect(classifiedAuth.fallbackEligible).toBe(true);

    const dailyQuotaErr = new Error(
      '{"error":{"code":429,"message":"Quota exceeded: Generate content requests per day limit exceeded"}}'
    );
    dailyQuotaErr.status = 429;
    const classifiedDaily = classifyHttpOrProviderError(dailyQuotaErr, 'gemini');
    expect(classifiedDaily.category).toBe('rate_limit');
    expect(classifiedDaily.quotaExhausted).toBe(true);
    expect(classifiedDaily.retryable).toBe(false);
    expect(classifiedDaily.fallbackEligible).toBe(true);

    const gemini = new GeminiProvider({
      apiKey: 'fake',
      model: 'gemini-3-flash-preview',
      client: createFakeGeminiClient(async () => {
        throw fetchErr;
      }),
    });
    const groq = new GroqProvider({
      apiKey: 'fake-groq',
      model: 'qwen/qwen3.8-27b',
      fetchImpl: createFakeGroqFetch(async () => ({
        ok: true,
        json: async () => ({
          choices: [
            {
              message: {
                content:
                  '<think>Analyzing the ticket.</think>\n```json\n' +
                  JSON.stringify({
                    clusters: [
                      {
                        topic_name: 'SSO Login',
                        topic_description: 'SAML login errors',
                        representative_questions: ['SSO SAML error'],
                        ticket_ids: ['T1'],
                        frequency: 1,
                        confidence: 0.9,
                        relevant_keywords: ['sso'],
                      },
                    ],
                    ambiguous_ticket_ids: [],
                  }) +
                  '\n```',
              },
            },
          ],
          usage: { prompt_tokens: 40, completion_tokens: 30, total_tokens: 70 },
        }),
      })),
    });

    const { PromptService } = await import('../src/services/prompts/PromptService.js');
    const { AuditService } = await import('../src/services/audit/AuditService.js');
    const db = new SqliteAdapter(':memory:');
    const promptService = new PromptService({ db, auditService: new AuditService(db) });
    const prompt = promptService.getActivePrompt({
      workspaceId: null,
      promptKey: 'topic_clustering',
    });

    const manager = new AIProviderManager({
      primaryProvider: gemini,
      fallbackProvider: groq,
      maxRetries: 0,
      retryBaseDelayMs: 1,
    });
    const out = await manager.executeStructuredPrompt({ prompt, userPrompt: 'test', payload: {} });
    expect(out.providerName).toBe('groq');
    expect(out.fallbackActivated).toBe(true);
    expect(out.data.clusters[0].topic_name).toBe('SSO Login');
    db.close();
  });
});
