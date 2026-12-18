import { GoogleGenAI } from '@google/genai';
import { AIProviderError, classifyHttpOrProviderError } from './AIProviderError.js';

export class GeminiProvider {
  constructor({ apiKey, model, embeddingModel, timeoutMs = 30000, client = null }) {
    if (!apiKey && !client) {
      throw new Error('GEMINI_API_KEY is required when using GeminiProvider.');
    }
    this.providerName = 'gemini';
    this.modelName = model || 'gemini-3-flash-preview';
    this.embeddingModel = embeddingModel || 'gemini-embedding-001';
    this.timeoutMs = timeoutMs;
    this.client = client || new GoogleGenAI({ apiKey });
  }

  async embedTexts(texts) {
    if (!texts || texts.length === 0) return [];
    const vectors = new Array(texts.length);
    const concurrency = 6;
    let cursor = 0;

    const worker = async () => {
      while (cursor < texts.length) {
        const idx = cursor;
        cursor += 1;
        const text = texts[idx];
        try {
          const res = await withTimeout(
            this.client.models.embedContent({
              model: this.embeddingModel,
              contents: text,
            }),
            this.timeoutMs,
            'gemini'
          );
          const values = res?.embedding?.values || res?.embeddings?.[0]?.values;
          if (!Array.isArray(values) || values.length === 0) {
            throw new AIProviderError('Gemini embedding response did not contain vector values.', {
              provider: 'gemini',
              category: 'malformed_response',
              retryable: true,
              fallbackEligible: false,
            });
          }
          vectors[idx] = normalizeVector(values);
        } catch (err) {
          throw classifyHttpOrProviderError(err, 'gemini');
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(concurrency, texts.length) }, () => worker()));
    return vectors;
  }

  async generateStructuredJSON({ systemInstruction, userPrompt, timeoutMs }) {
    const effectiveTimeout = timeoutMs || this.timeoutMs;
    const genConfig = {
      systemInstruction,
      responseMimeType: 'application/json',
      temperature: 0.1,
    };
    if (/gemini-(2\.5|3)/i.test(this.modelName) && !/pro/i.test(this.modelName)) {
      genConfig.thinkingConfig = { thinkingBudget: 0 };
    }
    try {
      const response = await withTimeout(
        this.client.models.generateContent({
          model: this.modelName,
          contents: userPrompt,
          config: genConfig,
        }),
        effectiveTimeout,
        'gemini'
      );

      const finishReason = response?.candidates?.[0]?.finishReason;
      if (finishReason && String(finishReason).toUpperCase().includes('SAFETY')) {
        throw new AIProviderError(`Gemini blocked response due to safety filter (${finishReason}).`, {
          provider: 'gemini',
          category: 'safety_refusal',
          statusCode: 400,
          retryable: false,
          fallbackEligible: false,
        });
      }

      const text = response?.text;
      if (!text) {
        throw new AIProviderError('Empty response received from Gemini model.', {
          provider: 'gemini',
          category: 'malformed_response',
          retryable: true,
          fallbackEligible: true,
        });
      }

      const usage = response?.usageMetadata || {};
      return {
        text,
        usage: {
          inputTokens: usage.promptTokenCount ?? null,
          outputTokens: usage.candidatesTokenCount ?? null,
          totalTokens: usage.totalTokenCount ?? null,
        },
      };
    } catch (err) {
      throw classifyHttpOrProviderError(err, 'gemini');
    }
  }
}

function withTimeout(promise, timeoutMs, providerName) {
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(
        new AIProviderError(`${providerName} request timed out after ${timeoutMs}ms.`, {
          provider: providerName,
          category: 'timeout',
          statusCode: 408,
          retryable: true,
          fallbackEligible: true,
        })
      );
    }, timeoutMs);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timer));
}

function normalizeVector(vec) {
  let norm = 0;
  for (const v of vec) norm += v * v;
  norm = Math.sqrt(norm) || 1;
  return vec.map((v) => v / norm);
}
