export class AIProviderError extends Error {
  constructor(
    message,
    {
      provider = 'unknown',
      category = 'unknown',
      statusCode = null,
      retryable = false,
      fallbackEligible = false,
      retryAfterMs = null,
      quotaExhausted = false,
      cause = null,
    } = {}
  ) {
    super(message);
    this.name = 'AIProviderError';
    this.provider = provider;
    this.category = category;
    this.statusCode = statusCode;
    this.retryable = retryable;
    this.fallbackEligible = fallbackEligible;
    this.retryAfterMs = retryAfterMs;
    this.quotaExhausted = quotaExhausted;
    this.cause = cause;
  }
}

export function classifyHttpOrProviderError(err, providerName) {
  if (err instanceof AIProviderError) return err;

  const status = err?.status ?? err?.statusCode ?? err?.response?.status ?? null;
  const retryAfterMs = Number.isFinite(err?.retryAfterMs) ? err.retryAfterMs : null;
  const baseMsg = String(err?.message || 'AI provider request failed');
  const causeCode = err?.cause?.code ? String(err.cause.code) : '';
  const causeMsg = err?.cause?.message ? String(err.cause.message) : '';
  const causeSuffix = [causeCode, causeMsg && causeMsg !== baseMsg ? causeMsg : '']
    .filter(Boolean)
    .join(': ');
  const msg = causeSuffix && !baseMsg.includes(causeSuffix) ? `${baseMsg} (${causeSuffix})` : baseMsg;
  const lower = msg.toLowerCase();

  if (err?.name === 'AbortError' || err?.name === 'TimeoutError' || lower.includes('timed out') || lower.includes('timeout')) {
    return new AIProviderError(`${providerName} request timed out: ${msg}`, {
      provider: providerName,
      category: 'timeout',
      statusCode: 408,
      retryable: true,
      fallbackEligible: true,
      retryAfterMs,
      cause: err,
    });
  }

  if (
    status === 401 ||
    status === 403 ||
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('invalid api key') ||
    lower.includes('incorrect api key') ||
    lower.includes('unauthorized')
  ) {
    return new AIProviderError(`${providerName} authentication error: ${msg}`, {
      provider: providerName,
      category: 'auth_error',
      statusCode: status || 401,
      retryable: false,
      fallbackEligible: true,
      cause: err,
    });
  }

  if (status === 429 || lower.includes('429') || lower.includes('rate limit') || lower.includes('resource_exhausted') || lower.includes('quota')) {
    const isDailyQuota =
      lower.includes('perday') ||
      lower.includes('requests per day') ||
      lower.includes('requests_per_day') ||
      lower.includes('per day limit') ||
      lower.includes('generaterequestsperday') ||
      lower.includes('daily limit') ||
      lower.includes('daily quota');
    const isHardRequestOversize =
      lower.includes('request too large') && lower.includes('reduce max_tokens');

    return new AIProviderError(`${providerName} rate limited: ${msg}`, {
      provider: providerName,
      category: 'rate_limit',
      statusCode: 429,
      retryable: !isDailyQuota && !isHardRequestOversize,
      fallbackEligible: true,
      retryAfterMs,
      quotaExhausted: isDailyQuota,
      cause: err,
    });
  }

  if (lower.includes('safety') || lower.includes('blocked') || lower.includes('prohibited') || lower.includes('recitation')) {
    return new AIProviderError(`${providerName} safety refusal: ${msg}`, {
      provider: providerName,
      category: 'safety_refusal',
      statusCode: status || 400,
      retryable: false,
      fallbackEligible: false,
      cause: err,
    });
  }

  if (status === 400 || status === 422 || lower.includes('invalid argument') || lower.includes('invalid input')) {
    return new AIProviderError(`${providerName} validation error: ${msg}`, {
      provider: providerName,
      category: 'validation_error',
      statusCode: status || 400,
      retryable: false,
      fallbackEligible: false,
      cause: err,
    });
  }

  if (status >= 500 || lower.includes('503') || lower.includes('502') || lower.includes('500') || lower.includes('unavailable') || lower.includes('overloaded')) {
    return new AIProviderError(`${providerName} server error: ${msg}`, {
      provider: providerName,
      category: 'server_error',
      statusCode: status || 503,
      retryable: true,
      fallbackEligible: true,
      cause: err,
    });
  }

  if (
    lower.includes('econnreset') ||
    lower.includes('enotfound') ||
    lower.includes('econnrefused') ||
    lower.includes('etimedout') ||
    lower.includes('eperm') ||
    lower.includes('fetch failed') ||
    lower.includes('network')
  ) {
    return new AIProviderError(`${providerName} network error: ${msg}`, {
      provider: providerName,
      category: 'network_error',
      statusCode: status,
      retryable: true,
      fallbackEligible: true,
      cause: err,
    });
  }

  return new AIProviderError(`${providerName} error: ${msg}`, {
    provider: providerName,
    category: 'provider_error',
    statusCode: status,
    retryable: true,
    fallbackEligible: true,
    cause: err,
  });
}
