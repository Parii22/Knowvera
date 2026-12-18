import { GeminiProvider } from './GeminiProvider.js';
import { GroqProvider } from './GroqProvider.js';
import { MockAIProvider } from './MockAIProvider.js';
import { AIProviderManager } from './AIProviderManager.js';

export function buildSingleProvider(name, config) {
  const normalized = String(name || 'mock').trim().toLowerCase();
  if (normalized === 'gemini') {
    return new GeminiProvider({
      apiKey: config.geminiApiKey,
      model: config.geminiModel,
      embeddingModel: config.geminiEmbeddingModel,
      timeoutMs: config.aiRequestTimeoutMs,
    });
  }
  if (normalized === 'groq') {
    return new GroqProvider({
      apiKey: config.groqApiKey,
      model: config.groqModel,
      timeoutMs: config.aiRequestTimeoutMs,
    });
  }
  if (normalized === 'mock') {
    return new MockAIProvider({
      model: 'mock-gemini-local',
      embeddingModel: 'mock-embedding-local',
    });
  }
  throw new Error(
    `Unsupported AI_PROVIDER "${name}". Supported values: gemini, groq, mock.`
  );
}

export function createAIProvider(config) {
  return buildSingleProvider(config.aiProvider || 'mock', config);
}

export function createAIProviderManager({
  config,
  db = null,
  primaryProviderOverride = null,
  fallbackProviderOverride = null,
}) {
  const primaryProvider = primaryProviderOverride || createAIProvider(config);

  let fallbackProvider = fallbackProviderOverride;
  if (!fallbackProvider && primaryProvider.providerName !== 'mock') {
    const fbName = String(config.aiFallbackProvider || 'none').trim().toLowerCase();
    if (fbName === 'groq' && primaryProvider.providerName !== 'groq') {
      if (config.groqApiKey) {
        fallbackProvider = buildSingleProvider('groq', config);
      } else {
        console.warn(
          '[AIProviderManager] AI_FALLBACK_PROVIDER=groq is set, but GROQ_API_KEY is empty; automatic fallback disabled.'
        );
      }
    }
  }

  return new AIProviderManager({
    primaryProvider,
    fallbackProvider,
    db,
    maxRetries: config.aiMaxRetries ?? 2,
    retryBaseDelayMs: config.aiRetryBaseDelayMs ?? 250,
    timeoutMs: config.aiRequestTimeoutMs ?? 30000,
    circuitBreakerThreshold: config.aiCircuitBreakerThreshold ?? 3,
    circuitBreakerCooldownMs: config.aiCircuitBreakerCooldownMs ?? 60000,
  });
}

/**
 * Executes versioned prompts through AIProviderManager (or a single provider)
 * with strict JSON schema validation, controlled retries, fallback, and telemetry logging.
 */
export class StructuredAiRunner {
  constructor({ aiProvider, aiManager = null, promptService, maxRetries = 2 }) {
    this.promptService = promptService;
    this.aiManager =
      aiManager ||
      (aiProvider instanceof AIProviderManager
        ? aiProvider
        : new AIProviderManager({
            primaryProvider: aiProvider,
            maxRetries,
            retryBaseDelayMs: 0,
          }));
  }

  async runPrompt({
    workspaceId,
    promptKey,
    payload,
    analysisRunId = null,
    stageName = 'unspecified',
  }) {
    const prompt = this.promptService.getActivePrompt({ workspaceId, promptKey });
    const serializedPayload = JSON.stringify(payload, null, 2);
    const userPrompt = prompt.user_template.replace('{{payload}}', serializedPayload);

    return this.aiManager.executeStructuredPrompt({
      prompt,
      userPrompt,
      payload,
      workspaceId,
      analysisRunId,
      stageName,
    });
  }
}
