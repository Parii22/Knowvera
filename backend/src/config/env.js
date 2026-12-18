import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../../..');

dotenv.config({ path: path.join(rootDir, '.env') });

export function loadConfig(overrides = {}) {
  const rawSqlitePath =
    overrides.SQLITE_DB_PATH ??
    process.env.SQLITE_DB_PATH ??
    'backend/data/knowledge_gap_detector.sqlite';
  const resolvedSqlitePath =
    rawSqlitePath === ':memory:' || path.isAbsolute(rawSqlitePath)
      ? rawSqlitePath
      : path.resolve(rootDir, rawSqlitePath);

  return {
    port: Number(overrides.PORT ?? process.env.PORT ?? 4000),
    nodeEnv: overrides.NODE_ENV ?? process.env.NODE_ENV ?? 'development',
    frontendOrigin: overrides.FRONTEND_ORIGIN ?? process.env.FRONTEND_ORIGIN ?? 'http://localhost:5173',

    dbProvider: overrides.DB_PROVIDER ?? process.env.DB_PROVIDER ?? 'sqlite',
    sqliteDbPath: resolvedSqlitePath,

    authProvider: overrides.AUTH_PROVIDER ?? process.env.AUTH_PROVIDER ?? 'local',
    localJwtSecret:
      overrides.LOCAL_JWT_SECRET ??
      process.env.LOCAL_JWT_SECRET ??
      'dev-only-insecure-secret-change-in-env',

    supabaseUrl: overrides.SUPABASE_URL ?? process.env.SUPABASE_URL ?? '',
    supabaseAnonKey: overrides.SUPABASE_ANON_KEY ?? process.env.SUPABASE_ANON_KEY ?? '',
    supabaseServiceRoleKey:
      overrides.SUPABASE_SERVICE_ROLE_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY ?? '',

    aiProvider: (overrides.AI_PROVIDER || process.env.AI_PROVIDER || 'mock').trim().toLowerCase(),
    aiFallbackProvider: (
      overrides.AI_FALLBACK_PROVIDER ||
      process.env.AI_FALLBACK_PROVIDER ||
      'none'
    )
      .trim()
      .toLowerCase(),
    geminiApiKey: (overrides.GEMINI_API_KEY ?? process.env.GEMINI_API_KEY ?? '').trim(),
    geminiModel: (overrides.GEMINI_MODEL || process.env.GEMINI_MODEL || 'gemini-3-flash-preview').trim(),
    geminiEmbeddingModel: (
      overrides.GEMINI_EMBEDDING_MODEL ||
      process.env.GEMINI_EMBEDDING_MODEL ||
      'gemini-embedding-001'
    ).trim(),

    groqApiKey: (overrides.GROQ_API_KEY ?? process.env.GROQ_API_KEY ?? '').trim(),
    groqModel: (overrides.GROQ_MODEL || process.env.GROQ_MODEL || 'qwen/qwen3.8-27b').trim(),

    aiRequestTimeoutMs: Number(
      overrides.AI_REQUEST_TIMEOUT_MS ?? process.env.AI_REQUEST_TIMEOUT_MS ?? 30000
    ),
    aiMaxRetries: Number(overrides.AI_MAX_RETRIES ?? process.env.AI_MAX_RETRIES ?? 2),
    aiRetryBaseDelayMs: Number(
      overrides.AI_RETRY_BASE_DELAY_MS ?? process.env.AI_RETRY_BASE_DELAY_MS ?? 250
    ),
    aiCircuitBreakerThreshold: Number(
      overrides.AI_CIRCUIT_BREAKER_THRESHOLD ?? process.env.AI_CIRCUIT_BREAKER_THRESHOLD ?? 3
    ),
    aiCircuitBreakerCooldownMs: Number(
      overrides.AI_CIRCUIT_BREAKER_COOLDOWN_MS ??
        process.env.AI_CIRCUIT_BREAKER_COOLDOWN_MS ??
        60000
    ),

    vectorStore: overrides.VECTOR_STORE ?? process.env.VECTOR_STORE ?? 'sqlite',

    defaultSimilarityThreshold: Number(
      overrides.DEFAULT_SIMILARITY_THRESHOLD ?? process.env.DEFAULT_SIMILARITY_THRESHOLD ?? 0.78
    ),
    defaultWeights: {
      frequency: Number(
        overrides.DEFAULT_WEIGHT_FREQUENCY ?? process.env.DEFAULT_WEIGHT_FREQUENCY ?? 0.5
      ),
      severity: Number(
        overrides.DEFAULT_WEIGHT_SEVERITY ?? process.env.DEFAULT_WEIGHT_SEVERITY ?? 0.3
      ),
      recency: Number(overrides.DEFAULT_WEIGHT_RECENCY ?? process.env.DEFAULT_WEIGHT_RECENCY ?? 0.2),
    },
    maxUploadFileBytes: Number(
      overrides.MAX_UPLOAD_FILE_BYTES ?? process.env.MAX_UPLOAD_FILE_BYTES ?? 5 * 1024 * 1024
    ),
    defaultRetentionDays: Number(
      overrides.DEFAULT_RETENTION_DAYS ?? process.env.DEFAULT_RETENTION_DAYS ?? 365
    ),
  };
}

export const config = loadConfig();
