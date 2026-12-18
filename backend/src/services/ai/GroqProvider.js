import { AIProviderError, classifyHttpOrProviderError } from './AIProviderError.js';

const GROQ_CHAT_URL = 'https://api.groq.com/openai/v1/chat/completions';

function parseRetryAfterHeaderMs(headers) {
  const raw = headers?.get?.('retry-after');
  if (!raw) return null;
  const secs = Number(raw);
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(120000, Math.ceil(secs * 1000) + 250);
  }
  const dateMs = Date.parse(raw);
  if (!Number.isNaN(dateMs)) {
    return Math.min(120000, Math.max(0, dateMs - Date.now() + 250));
  }
  return null;
}

/**
 * Official Groq REST provider supporting structured JSON output over the same prompt contracts
 * and Zod schemas as GeminiProvider.
 */
export class GroqProvider {
  constructor({
    apiKey,
    model,
    timeoutMs = 30000,
    maxTokens = 1024,
    fetchImpl = null,
    baseUrl = GROQ_CHAT_URL,
  }) {
    if (!apiKey) {
      throw new Error('GROQ_API_KEY is required when Groq fallback or primary is enabled.');
    }
    this.providerName = 'groq';
    this.modelName = model || 'qwen/qwen3.8-27b';
    this.embeddingModel = 'none';
    this.apiKey = apiKey;
    this.timeoutMs = timeoutMs;
    this.maxTokens = maxTokens;
    this.fetchImpl = fetchImpl || globalThis.fetch;
    this.baseUrl = baseUrl;
  }

  async embedTexts() {
    throw new AIProviderError('GroqProvider does not host text embedding models.', {
      provider: 'groq',
      category: 'validation_error',
      retryable: false,
      fallbackEligible: false,
    });
  }

  async generateStructuredJSON({ systemInstruction, userPrompt, timeoutMs }) {
    const effectiveTimeout = timeoutMs || this.timeoutMs;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), effectiveTimeout);

    try {
      const response = await this.fetchImpl(this.baseUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: this.modelName,
          temperature: 0.1,
          max_tokens: this.maxTokens,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemInstruction },
            { role: 'user', content: userPrompt },
          ],
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}));
        const errMsg = errBody?.error?.message || `Groq HTTP ${response.status}`;
        const err = new Error(errMsg);
        err.status = response.status;
        err.retryAfterMs = parseRetryAfterHeaderMs(response.headers);
        throw classifyHttpOrProviderError(err, 'groq');
      }

      const data = await response.json();
      const text = data?.choices?.[0]?.message?.content;
      if (!text) {
        throw new AIProviderError('Empty response received from Groq model.', {
          provider: 'groq',
          category: 'malformed_response',
          retryable: true,
          fallbackEligible: true,
        });
      }

      const usage = data?.usage || {};
      return {
        text,
        usage: {
          inputTokens: usage.prompt_tokens ?? null,
          outputTokens: usage.completion_tokens ?? null,
          totalTokens: usage.total_tokens ?? null,
        },
      };
    } catch (err) {
      throw classifyHttpOrProviderError(err, 'groq');
    } finally {
      clearTimeout(timer);
    }
  }
}
