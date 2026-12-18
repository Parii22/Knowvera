import { describe, expect, it } from 'vitest';
import { GeminiProvider } from '../src/services/ai/GeminiProvider.js';
import { GroqProvider } from '../src/services/ai/GroqProvider.js';
import { AIProviderManager } from '../src/services/ai/AIProviderManager.js';
import { classifyCandidateRelevance, SqliteVectorStore } from '../src/services/vector/VectorStore.js';
import { CoverageEvaluationService } from '../src/services/analysis/CoverageEvaluationService.js';

function createPromptSpec(key) {
  return {
    prompt_key: key,
    version: '1.0.0',
    system_instruction: 'Return JSON only.',
    zodSchema: {
      safeParse: (v) => ({ success: true, data: v }),
    },
  };
}

describe('Phase 12: Provider Rate-Limit Safeguards, Retrieval Thresholds & Coverage Guardrails', () => {
  it('short-circuits retries on daily quota exhaustion and respects quota cooldown without re-probing', async () => {
    let geminiCalls = 0;
    const gemini = new GeminiProvider({
      apiKey: 'fake',
      model: 'gemini-3-flash-preview',
      client: {
        models: {
          generateContent: async () => {
            geminiCalls += 1;
            const err = new Error(
              '429 RESOURCE_EXHAUSTED: Quota exceeded for metric: GenerateRequestsPerDayPerProjectPerModel-FreeTier, quotaValue: 20'
            );
            err.status = 429;
            throw err;
          },
        },
      },
    });

    let capturedMaxTokens = null;
    const groq = new GroqProvider({
      apiKey: 'fake-groq',
      model: 'qwen/qwen3.8-27b',
      maxTokens: 900,
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(init.body);
        capturedMaxTokens = body.max_tokens;
        return {
          ok: true,
          json: async () => ({
            choices: [{ message: { content: JSON.stringify({ ok: true }) } }],
            usage: { prompt_tokens: 40, completion_tokens: 120, total_tokens: 160 },
          }),
        };
      },
    });

    const manager = new AIProviderManager({
      primaryProvider: gemini,
      fallbackProvider: groq,
      maxRetries: 3,
      retryBaseDelayMs: 5,
      circuitBreakerCooldownMs: 5,
      quotaCooldownMs: 60000,
    });

    const prompt = createPromptSpec('test_prompt');
    const r1 = await manager.executeStructuredPrompt({ prompt, userPrompt: 'u1', payload: {} });
    const r2 = await manager.executeStructuredPrompt({ prompt, userPrompt: 'u2', payload: {} });

    expect(geminiCalls).toBe(1); // Did not blindly retry daily quota or re-probe on second call
    expect(r1.providerName).toBe('groq');
    expect(r2.providerName).toBe('groq');
    expect(capturedMaxTokens).toBe(900);

    const snapshot = manager.getHealthSnapshot();
    const groqHealth = snapshot.providers.find((p) => p.provider === 'groq');
    expect(groqHealth.outputTokensLastMinute).toBe(240);
  });

  it('serializes concurrent provider calls via FIFO queue and parses Retry-After headers', async () => {
    let activeCalls = 0;
    let maxObservedConcurrency = 0;
    let firstAttempt = true;

    const groq = new GroqProvider({
      apiKey: 'fake-groq',
      model: 'qwen/qwen3.8-27b',
      fetchImpl: async () => {
        activeCalls += 1;
        maxObservedConcurrency = Math.max(maxObservedConcurrency, activeCalls);
        await new Promise((r) => setTimeout(r, 15));
        activeCalls -= 1;

        if (firstAttempt) {
          firstAttempt = false;
          return {
            ok: false,
            status: 429,
            headers: new Headers({ 'retry-after': '0' }),
            json: async () => ({ error: { message: 'Temporary OTPM burst' } }),
          };
        }
        return {
          ok: true,
          json: async () => ({
            choices: [{ message: { content: JSON.stringify({ ok: true }) } }],
            usage: { prompt_tokens: 20, completion_tokens: 30, total_tokens: 50 },
          }),
        };
      },
    });

    const manager = new AIProviderManager({
      primaryProvider: groq,
      maxRetries: 2,
      retryBaseDelayMs: 5,
    });

    const prompt = createPromptSpec('queue_test');
    const results = await Promise.all([
      manager.executeStructuredPrompt({ prompt, userPrompt: 'a', payload: {} }),
      manager.executeStructuredPrompt({ prompt, userPrompt: 'b', payload: {} }),
      manager.executeStructuredPrompt({ prompt, userPrompt: 'c', payload: {} }),
    ]);

    expect(results).toHaveLength(3);
    expect(maxObservedConcurrency).toBe(1);
  });

  it('distinguishes strong, weak, and no relevant candidates and enforces minimum similarity cutoff', () => {
    expect(classifyCandidateRelevance(0.7925)).toBe('strong_candidate');
    expect(classifyCandidateRelevance(0.6711)).toBe('weak_candidate');
    expect(classifyCandidateRelevance(0.6218)).toBe('no_relevant_candidate');

    const store = new SqliteVectorStore(null);
    const queryVector = [1, 0, 0];
    const articles = [
      { id: 'a-strong', title: 'Strong Match', status: 'published' },
      { id: 'a-weak', title: 'Weak Match', status: 'published' },
      { id: 'a-irrelevant', title: 'Support Escalation Timeframes', status: 'published' },
    ];
    const vecMap = new Map([
      ['a-strong', [0.8, 0.6, 0]], // cos = 0.8
      ['a-weak', [0.66, 0.751265, 0]], // cos = 0.66
      ['a-irrelevant', [0.62, 0.784601, 0]], // cos = 0.62 < 0.64 cutoff
    ]);

    const matches = store.searchSimilarArticles({
      queryVector,
      articles,
      articleVectorMap: vecMap,
      topK: 3,
      minScore: 0.64,
    });

    expect(matches).toHaveLength(2);
    expect(matches[0].article.id).toBe('a-strong');
    expect(matches[0].relevanceTier).toBe('strong_candidate');
    expect(matches[1].article.id).toBe('a-weak');
    expect(matches[1].relevanceTier).toBe('weak_candidate');
  });

  it('escalates logically inconsistent PARTIALLY_COVERED (empty missing_information) to NEEDS_REVIEW', async () => {
    const inserted = [];
    const fakeDb = {
      transaction: (fn) => fn(),
      run: (_sql, params) => inserted.push(params),
    };
    const fakeRunner = {
      runPrompt: async () => ({
        data: {
          coverage_status: 'PARTIALLY_COVERED',
          matched_articles: [
            { article_id: 'DEMO-KB-01', relevance: 'relevant', covers_intent: true, notes: 'Reset steps' },
          ],
          explanation: 'Article solves the problem directly.',
          supporting_evidence: [
            { article_id: 'DEMO-KB-01', excerpt: 'enter one of your saved backup verification codes' },
          ],
          missing_information: [],
          confidence: 0.95,
        },
      }),
    };

    const service = new CoverageEvaluationService({ db: fakeDb, aiRunner: fakeRunner });
    const candidateMap = new Map([
      [
        'c1',
        [
          {
            article: {
              id: 'art-1',
              external_article_id: 'DEMO-KB-01',
              title: 'Recovering 2FA',
              category: 'Auth',
              last_updated: '2026-10-01',
              content: 'If you are locked out, enter one of your saved backup verification codes on login.',
            },
            similarityScore: 0.7696,
            relevanceTier: 'strong_candidate',
          },
        ],
      ],
    ]);

    const res = await service.evaluateRun({
      workspaceId: 'w1',
      analysisRunId: 'r1',
      clusters: [
        {
          id: 'c1',
          topic_name: '2FA Authenticator Reset on New Device',
          topic_description: 'Reset 2FA on new phone',
          representative_questions: ['How do I reset 2FA authenticator on new phone'],
          relevant_keywords: ['2fa', 'reset'],
          ticket_frequency: 3,
        },
      ],
      candidateMappingsByCluster: candidateMap,
    });

    expect(res[0].coverage_status).toBe('NEEDS_REVIEW');
  });
});
