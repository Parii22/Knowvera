import crypto from 'node:crypto';
import { AIProviderError, classifyHttpOrProviderError } from './AIProviderError.js';

function sleep(ms) {
  if (!ms || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractRateLimitDelayMs(err, defaultWaitMs) {
  if (Number.isFinite(err?.retryAfterMs) && err.retryAfterMs > 0) {
    return Math.min(120000, Math.ceil(err.retryAfterMs));
  }
  const msg = String(err?.message || '');
  // Groq style: "Please try again in 5.04s" or "Please try again in 850ms"
  const secMatch = msg.match(/try again in\s+(\d+(?:\.\d+)?)\s*s\b/i);
  if (secMatch) {
    return Math.min(65000, Math.ceil(Number(secMatch[1]) * 1000) + 500);
  }
  const msMatch = msg.match(/try again in\s+(\d+(?:\.\d+)?)\s*ms\b/i);
  if (msMatch) {
    return Math.min(65000, Math.ceil(Number(msMatch[1])) + 250);
  }
  // Gemini style: "retryDelay":"18s" or "retry in 18.5s"
  const geminiMatch = msg.match(/retry(?:Delay["':\s]+| in )(\d+(?:\.\d+)?)\s*s/i);
  if (geminiMatch) {
    return Math.min(65000, Math.ceil(Number(geminiMatch[1]) * 1000) + 500);
  }
  return defaultWaitMs;
}

function parseAndValidateJson(rawOutput, prompt, providerName) {
  const rawText = typeof rawOutput === 'string' ? rawOutput : rawOutput?.text;
  const usage = (typeof rawOutput === 'object' && rawOutput?.usage) || {};

  let parsed;
  try {
    if (typeof rawText === 'string') {
      const cleaned = rawText
        .trim()
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();
      try {
        parsed = JSON.parse(cleaned);
      } catch (firstErr) {
        const firstBrace = cleaned.indexOf('{');
        const lastBrace = cleaned.lastIndexOf('}');
        if (firstBrace !== -1 && lastBrace > firstBrace) {
          parsed = JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
        } else {
          throw firstErr;
        }
      }
    } else {
      parsed = rawText;
    }
  } catch (jsonErr) {
    throw new AIProviderError(`Malformed JSON from ${providerName}: ${jsonErr.message}`, {
      provider: providerName,
      category: 'malformed_response',
      retryable: true,
      fallbackEligible: true,
      cause: jsonErr,
    });
  }

  const validated = prompt.zodSchema.safeParse(parsed);
  if (!validated.success) {
    const issues = validated.error.issues
      .map((i) => `${i.path.join('.') || 'root'}: ${i.message}`)
      .join('; ');
    throw new AIProviderError(
      `AI response failed schema validation (${prompt.prompt_key}) on ${providerName}: ${issues}`,
      {
        provider: providerName,
        category: 'schema_error',
        retryable: true,
        fallbackEligible: true,
      }
    );
  }

  return { data: validated.data, usage };
}

/**
 * Centralized AI provider manager supporting primary selection, controlled retries with
 * exponential backoff, circuit breaking, automatic fallback (e.g. Gemini -> Groq),
 * per-provider health/latency metrics, and persistent execution logging.
 */
export class AIProviderManager {
  constructor({
    primaryProvider,
    fallbackProvider = null,
    db = null,
    maxRetries = 2,
    retryBaseDelayMs = 200,
    timeoutMs = 30000,
    circuitBreakerThreshold = 3,
    circuitBreakerCooldownMs = 60000,
    quotaCooldownMs = 15 * 60 * 1000,
    providerOutputTokenBudgetPerMin = null,
  }) {
    if (!primaryProvider) {
      throw new Error('AIProviderManager requires a primaryProvider.');
    }
    this.primary = primaryProvider;
    this.fallback = fallbackProvider;
    this.db = db;
    this.maxRetries = maxRetries;
    this.retryBaseDelayMs = retryBaseDelayMs;
    this.timeoutMs = timeoutMs;
    this.circuitBreakerThreshold = circuitBreakerThreshold;
    this.circuitBreakerCooldownMs = circuitBreakerCooldownMs;
    this.quotaCooldownMs = quotaCooldownMs;
    this.providerOutputTokenBudgetPerMin = providerOutputTokenBudgetPerMin;

    this.health = new Map();
    this._providerSemaphores = new Map();
    this._cooldownUntil = new Map();
    this._tokenWindows = new Map();
    this._initHealth(this.primary);
    if (this.fallback) this._initHealth(this.fallback);
  }

  get providerName() {
    return this.primary.providerName;
  }

  get modelName() {
    return this.primary.modelName;
  }

  get embeddingModel() {
    return this.primary.embeddingModel || 'none';
  }

  _initHealth(provider) {
    if (!provider) return;
    if (!this.health.has(provider.providerName)) {
      this.health.set(provider.providerName, {
        provider: provider.providerName,
        model: provider.modelName,
        circuitState: 'closed', // closed | open | half_open
        consecutiveFailures: 0,
        openedAt: null,
        openDurationMs: this.circuitBreakerCooldownMs,
        totalRequests: 0,
        totalSuccesses: 0,
        totalFailures: 0,
        totalFallbacksTriggered: 0,
        totalLatencyMs: 0,
        avgLatencyMs: 0,
        outputTokensLastMinute: 0,
        lastError: null,
        lastErrorAt: null,
        lastSuccessAt: null,
      });
    }
  }

  _getMaxConcurrency(providerName) {
    // Keep Gemini at 2 to avoid slamming 5 RPM free-tier burst ceilings; keep Groq/mock serial
    return providerName === 'gemini' ? 2 : 1;
  }

  async _enqueueProviderTask(providerName, taskFn) {
    const limit = this._getMaxConcurrency(providerName);
    let state = this._providerSemaphores.get(providerName);
    if (!state) {
      state = { active: 0, queue: [] };
      this._providerSemaphores.set(providerName, state);
    }

    if (state.active >= limit) {
      await new Promise((resolve) => state.queue.push(resolve));
    }
    state.active += 1;
    try {
      return await taskFn();
    } finally {
      state.active -= 1;
      const next = state.queue.shift();
      if (next) next();
    }
  }

  _recordTokenWindow(providerName, outputTokens) {
    const now = Date.now();
    const entries = (this._tokenWindows.get(providerName) || []).filter(
      (e) => now - e.ts < 60000
    );
    if (Number.isFinite(outputTokens) && outputTokens > 0) {
      entries.push({ ts: now, tokens: outputTokens });
    }
    this._tokenWindows.set(providerName, entries);
    const total = entries.reduce((sum, e) => sum + e.tokens, 0);
    const h = this.health.get(providerName);
    if (h) h.outputTokensLastMinute = total;
    return total;
  }

  _canUseProvider(providerName) {
    const h = this.health.get(providerName);
    if (!h) return true;
    if (h.circuitState === 'closed' || h.circuitState === 'half_open') return true;
    const duration = h.openDurationMs || this.circuitBreakerCooldownMs;
    // Check cooldown elapsed -> move to half_open
    if (h.openedAt && Date.now() - h.openedAt >= duration) {
      h.circuitState = 'half_open';
      return true;
    }
    return false;
  }

  _recordSuccess(providerName, latencyMs, usage = {}) {
    const h = this.health.get(providerName);
    if (!h) return;
    h.totalRequests += 1;
    h.totalSuccesses += 1;
    h.consecutiveFailures = 0;
    h.circuitState = 'closed';
    h.openedAt = null;
    h.openDurationMs = this.circuitBreakerCooldownMs;
    h.totalLatencyMs += latencyMs;
    h.avgLatencyMs = Math.round(h.totalLatencyMs / h.totalSuccesses);
    h.lastSuccessAt = new Date().toISOString();
    this._cooldownUntil.delete(providerName);
    this._recordTokenWindow(providerName, usage?.outputTokens);
  }

  _recordFailure(providerName, err, latencyMs, { countTowardCircuit = false } = {}) {
    const h = this.health.get(providerName);
    if (!h) return;
    h.totalRequests += 1;
    h.totalFailures += 1;
    h.lastError = err?.message || 'Unknown error';
    h.lastErrorAt = new Date().toISOString();

    if (err?.quotaExhausted) {
      h.consecutiveFailures = this.circuitBreakerThreshold;
      h.circuitState = 'open';
      h.openedAt = Date.now();
      h.openDurationMs = this.quotaCooldownMs;
    } else if (countTowardCircuit && err?.fallbackEligible && err?.category !== 'rate_limit') {
      // Transient RPM burst 429s use short per-provider _cooldownUntil rather than a 60s circuit lockout
      h.consecutiveFailures += 1;
      if (h.consecutiveFailures >= this.circuitBreakerThreshold) {
        h.circuitState = 'open';
        h.openedAt = Date.now();
        h.openDurationMs = this.circuitBreakerCooldownMs;
      }
    }
    void latencyMs;
  }

  _persistLog({
    workspaceId = null,
    analysisRunId = null,
    primaryProvider,
    providerName,
    modelName,
    promptKey,
    promptVersion,
    stageName = 'unspecified',
    usage = {},
    latencyMs = 0,
    success,
    fallbackActivated,
    errorCode = null,
    errorMessage = null,
  }) {
    if (!this.db) return;
    try {
      this.db.run(
        `INSERT INTO ai_execution_logs (
          id, workspace_id, analysis_run_id, primary_provider, provider_name, model_name,
          prompt_key, prompt_version, stage_name, input_tokens, output_tokens, total_tokens,
          latency_ms, success, fallback_activated, error_code, error_message
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          crypto.randomUUID(),
          workspaceId,
          analysisRunId,
          primaryProvider,
          providerName,
          modelName,
          promptKey,
          promptVersion,
          stageName,
          usage?.inputTokens ?? null,
          usage?.outputTokens ?? null,
          usage?.totalTokens ?? null,
          Math.max(0, Math.round(latencyMs)),
          success ? 1 : 0,
          fallbackActivated ? 1 : 0,
          errorCode,
          errorMessage ? String(errorMessage).slice(0, 500) : null,
        ]
      );
    } catch {
      // Logging must never crash core workflow if non-workspace log context is absent
    }
  }

  async embedTexts(texts) {
    return this.primary.embedTexts(texts);
  }

  async _executeWithRetries({
    provider,
    prompt,
    userPrompt,
    payload,
    workspaceId,
    analysisRunId,
    stageName,
    fallbackActivated,
    hasFallback = false,
  }) {
    return this._enqueueProviderTask(provider.providerName, async () => {
      let lastError = null;
      for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
        const providerCooldownUntil = this._cooldownUntil.get(provider.providerName) || 0;
        const scheduledWaitMs = providerCooldownUntil - Date.now();
        if (attempt === 0 && scheduledWaitMs > 0) {
          if (hasFallback && scheduledWaitMs > 8000) {
            throw new AIProviderError(
              `Provider "${provider.providerName}" cooling down for ${scheduledWaitMs}ms; failing over.`,
              {
                provider: provider.providerName,
                category: 'rate_limit',
                statusCode: 429,
                retryable: false,
                fallbackEligible: true,
                retryAfterMs: scheduledWaitMs,
              }
            );
          }
          await sleep(scheduledWaitMs);
        }

        if (attempt > 0) {
          const expDelay = this.retryBaseDelayMs * 2 ** (attempt - 1);
          const jitter = Math.floor(
            Math.random() * Math.max(4, Math.floor(expDelay * 0.35))
          );
          let waitMs = expDelay + jitter;
          if (lastError?.category === 'rate_limit' && this.retryBaseDelayMs >= 50) {
            const suggestedMs = extractRateLimitDelayMs(lastError, 6000 * attempt);
            // If a fallback provider is configured and primary requests a long cooldown (> 8s),
            // fail over immediately instead of stalling the pipeline for minutes.
            if (hasFallback && suggestedMs > 8000) {
              throw lastError;
            }
            waitMs = Math.max(waitMs, 4000 * attempt, suggestedMs) + jitter;
          }
          await sleep(waitMs);
        }

        // Token-budget-aware pacing: if provider is near configured rolling 1-min output budget, pause briefly
        if (this.providerOutputTokenBudgetPerMin && this.retryBaseDelayMs >= 50) {
          const usedLastMin = this._recordTokenWindow(provider.providerName, 0);
          if (usedLastMin >= this.providerOutputTokenBudgetPerMin) {
            const entries = this._tokenWindows.get(provider.providerName) || [];
            const oldestTs = entries[0]?.ts || Date.now();
            const budgetWaitMs = Math.max(500, 60500 - (Date.now() - oldestTs));
            await sleep(budgetWaitMs);
          }
        }

        const startMs = Date.now();
        try {
          const rawOutput = await provider.generateStructuredJSON({
            promptKey: prompt.prompt_key,
            systemInstruction: prompt.system_instruction,
            userPrompt,
            payload,
            timeoutMs: this.timeoutMs,
          });

          const { data, usage } = parseAndValidateJson(rawOutput, prompt, provider.providerName);
          const latencyMs = Date.now() - startMs;
          this._recordSuccess(provider.providerName, latencyMs, usage);

          this._persistLog({
            workspaceId,
            analysisRunId,
            primaryProvider: this.primary.providerName,
            providerName: provider.providerName,
            modelName: provider.modelName,
            promptKey: prompt.prompt_key,
            promptVersion: prompt.version,
            stageName,
            usage,
            latencyMs,
            success: true,
            fallbackActivated,
          });

          return {
            data,
            usage,
            latencyMs,
            providerName: provider.providerName,
            modelName: provider.modelName,
            promptVersion: prompt.version,
            fallbackActivated,
          };
        } catch (rawErr) {
          const latencyMs = Date.now() - startMs;
          const err = classifyHttpOrProviderError(rawErr, provider.providerName);
          lastError = err;
          if (err.category === 'rate_limit' && this.retryBaseDelayMs >= 50) {
            const delayMs = extractRateLimitDelayMs(err, 6000);
            this._cooldownUntil.set(provider.providerName, Date.now() + delayMs);
          }
          const isFinalAttempt =
            attempt === this.maxRetries ||
            !err.retryable ||
            (hasFallback &&
              err.category === 'rate_limit' &&
              this.retryBaseDelayMs >= 50 &&
              extractRateLimitDelayMs(err, 9000) > 8000);
          this._recordFailure(provider.providerName, err, latencyMs, {
            countTowardCircuit: isFinalAttempt,
          });

          this._persistLog({
            workspaceId,
            analysisRunId,
            primaryProvider: this.primary.providerName,
            providerName: provider.providerName,
            modelName: provider.modelName,
            promptKey: prompt.prompt_key,
            promptVersion: prompt.version,
            stageName,
            latencyMs,
            success: false,
            fallbackActivated,
            errorCode: err.category,
            errorMessage: err.message,
          });

          if (!err.retryable) {
            throw err;
          }
        }
      }

      throw lastError;
    });
  }

  async executeStructuredPrompt({
    prompt,
    userPrompt,
    payload,
    workspaceId = null,
    analysisRunId = null,
    stageName = 'unspecified',
  }) {
    const primaryAllowed = this._canUseProvider(this.primary.providerName);
    let primaryErr = null;

    if (primaryAllowed) {
      try {
        return await this._executeWithRetries({
          provider: this.primary,
          prompt,
          userPrompt,
          payload,
          workspaceId,
          analysisRunId,
          stageName,
          fallbackActivated: false,
          hasFallback: Boolean(this.fallback),
        });
      } catch (err) {
        primaryErr = classifyHttpOrProviderError(err, this.primary.providerName);
        if (!primaryErr.fallbackEligible) {
          throw primaryErr;
        }
      }
    } else {
      primaryErr = new AIProviderError(
        `Circuit breaker OPEN for primary provider "${this.primary.providerName}".`,
        {
          provider: this.primary.providerName,
          category: 'circuit_open',
          retryable: false,
          fallbackEligible: true,
        }
      );
    }

    // Attempt automatic fallback only if configured and eligible (never fall back to Mock silently!)
    if (!this.fallback) {
      throw new Error(
        `AI prompt "${prompt.prompt_key}" failed on primary (${this.primary.providerName}) after ${
          this.maxRetries + 1
        } attempts: ${primaryErr?.message}`
      );
    }

    if (this.fallback.providerName === 'mock' && this.primary.providerName !== 'mock') {
      throw new Error('Refusing to silently substitute mock AI provider for real AI provider.');
    }

    const primaryHealth = this.health.get(this.primary.providerName);
    if (primaryHealth) primaryHealth.totalFallbacksTriggered += 1;

    try {
      return await this._executeWithRetries({
        provider: this.fallback,
        prompt,
        userPrompt,
        payload,
        workspaceId,
        analysisRunId,
        stageName,
        fallbackActivated: true,
      });
    } catch (fallbackErr) {
      throw new Error(
        `AI prompt "${prompt.prompt_key}" failed on both primary (${this.primary.providerName}: ${primaryErr?.message}) and fallback (${this.fallback.providerName}: ${fallbackErr?.message})`
      );
    }
  }

  resetCircuits() {
    this._cooldownUntil.clear();
    for (const h of this.health.values()) {
      h.circuitState = 'closed';
      h.consecutiveFailures = 0;
      h.openedAt = null;
      h.openDurationMs = this.circuitBreakerCooldownMs;
    }
  }

  getHealthSnapshot(workspaceId = null) {
    const providers = Array.from(this.health.values());
    const recentLogs =
      this.db && workspaceId
        ? this.db.all(
            `SELECT id, analysis_run_id, primary_provider, provider_name, model_name,
                    prompt_key, prompt_version, stage_name, executed_at, input_tokens,
                    output_tokens, total_tokens, latency_ms, success, fallback_activated,
                    error_code, error_message
             FROM ai_execution_logs
             WHERE workspace_id = ?
             ORDER BY executed_at DESC
             LIMIT 50`,
            [workspaceId]
          ).map((r) => ({
            ...r,
            success: Boolean(r.success),
            fallback_activated: Boolean(r.fallback_activated),
          }))
        : [];

    return {
      primaryProvider: this.primary.providerName,
      fallbackProvider: this.fallback?.providerName || null,
      providers,
      recentLogs,
    };
  }
}
