import crypto from 'node:crypto';

export function cosineSimilarity(a, b) {
  if (!a || !b || a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

export function computeCentroid(vectors) {
  if (!vectors || vectors.length === 0) return [];
  const dims = vectors[0].length;
  if (dims === 0) return [];
  const sum = new Array(dims).fill(0);
  for (const vec of vectors) {
    if (!vec || vec.length !== dims) {
      throw new Error(
        `Embedding dimension mismatch while computing centroid: expected ${dims}, got ${vec?.length ?? 0}.`
      );
    }
    for (let i = 0; i < dims; i += 1) {
      sum[i] += vec[i] || 0;
    }
  }
  let norm = 0;
  for (let i = 0; i < dims; i += 1) {
    sum[i] /= vectors.length;
    norm += sum[i] * sum[i];
  }
  norm = Math.sqrt(norm) || 1;
  return sum.map((v) => v / norm);
}

export function hashContent(text) {
  return crypto.createHash('sha256').update(String(text || '')).digest('hex');
}

export function classifyCandidateRelevance(
  score,
  { strongMinScore = 0.72, weakMinScore = 0.64 } = {}
) {
  const s = Number(score || 0);
  if (s >= strongMinScore) return 'strong_candidate';
  if (s >= weakMinScore) return 'weak_candidate';
  return 'no_relevant_candidate';
}

export class SqliteVectorStore {
  constructor(db) {
    this.provider = 'sqlite';
    this.db = db;
  }

  async ensureTicketEmbeddings({ workspaceId, tickets, aiProvider }) {
    const modelName = aiProvider.embeddingModel || 'mock-embedding-local';
    const existing = this.db.all(
      'SELECT ticket_id, embedding FROM ticket_embeddings WHERE workspace_id = ? AND model_name = ?',
      [workspaceId, modelName]
    );
    const map = new Map();
    const cachedDims = new Set();
    for (const r of existing) {
      try {
        const vec = JSON.parse(r.embedding);
        if (Array.isArray(vec) && vec.length > 0) {
          map.set(r.ticket_id, vec);
          cachedDims.add(vec.length);
        }
      } catch {
        // Recompute corrupted cache entry
      }
    }

    // If cached embeddings for this model have inconsistent dimensions, recompute all
    if (cachedDims.size > 1) {
      map.clear();
    }

    const missing = tickets.filter((t) => !map.has(t.id));
    if (missing.length > 0) {
      const vectors = await aiProvider.embedTexts(missing.map((t) => t.subject_redacted));
      const newDim = vectors[0]?.length || 0;

      // Ensure any previously cached vectors for this model match the newly generated dimension
      const staleIds = [];
      for (const [tid, vec] of map.entries()) {
        if (newDim > 0 && vec.length !== newDim) {
          staleIds.push(tid);
        }
      }
      if (staleIds.length > 0) {
        const extraTickets = tickets.filter((t) => staleIds.includes(t.id));
        const extraVecs = await aiProvider.embedTexts(extraTickets.map((t) => t.subject_redacted));
        extraTickets.forEach((t, idx) => {
          missing.push(t);
          vectors.push(extraVecs[idx]);
        });
      }

      this.db.transaction(() => {
        for (let i = 0; i < missing.length; i += 1) {
          const t = missing[i];
          const vec = vectors[i];
          this.db.run(
            `INSERT OR REPLACE INTO ticket_embeddings (id, workspace_id, ticket_id, model_name, embedding)
             VALUES (?, ?, ?, ?, ?)`,
            [crypto.randomUUID(), workspaceId, t.id, modelName, JSON.stringify(vec)]
          );
          map.set(t.id, vec);
        }
      });
    }
    return map;
  }

  async ensureArticleEmbeddings({ workspaceId, articles, aiProvider }) {
    const modelName = aiProvider.embeddingModel || 'mock-embedding-local';
    const existing = this.db.all(
      'SELECT article_id, content_hash, embedding FROM article_embeddings WHERE workspace_id = ? AND model_name = ?',
      [workspaceId, modelName]
    );
    const existingMap = new Map();
    const cachedDims = new Set();
    for (const r of existing) {
      try {
        const vec = JSON.parse(r.embedding);
        if (Array.isArray(vec) && vec.length > 0) {
          existingMap.set(r.article_id, { hash: r.content_hash, vec });
          cachedDims.add(vec.length);
        }
      } catch {
        // Recompute corrupted entry
      }
    }
    if (cachedDims.size > 1) {
      existingMap.clear();
    }

    const toEmbed = [];
    const result = new Map();

    for (const art of articles) {
      const fullText = `${art.title}\n${art.category}\n${art.content}`;
      const contentHash = hashContent(fullText);
      const cached = existingMap.get(art.id);
      if (cached && cached.hash === contentHash) {
        result.set(art.id, cached.vec);
      } else {
        toEmbed.push({ art, fullText, contentHash });
      }
    }

    if (toEmbed.length > 0) {
      const vectors = await aiProvider.embedTexts(toEmbed.map((x) => x.fullText));
      const newDim = vectors[0]?.length || 0;

      for (const [artId, vec] of [...result.entries()]) {
        if (newDim > 0 && vec.length !== newDim) {
          const art = articles.find((a) => a.id === artId);
          if (art) {
            const fullText = `${art.title}\n${art.category}\n${art.content}`;
            const [reVec] = await aiProvider.embedTexts([fullText]);
            toEmbed.push({ art, fullText, contentHash: hashContent(fullText) });
            vectors.push(reVec);
            result.delete(artId);
          }
        }
      }

      this.db.transaction(() => {
        for (let i = 0; i < toEmbed.length; i += 1) {
          const { art, contentHash } = toEmbed[i];
          const vec = vectors[i];
          this.db.run(
            `INSERT OR REPLACE INTO article_embeddings (id, workspace_id, article_id, model_name, content_hash, embedding)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [crypto.randomUUID(), workspaceId, art.id, modelName, contentHash, JSON.stringify(vec)]
          );
          result.set(art.id, vec);
        }
      });
    }
    return result;
  }

  searchSimilarArticles({
    queryVector,
    articles,
    articleVectorMap,
    topK = 3,
    minScore = 0.64,
    strongMinScore = 0.72,
    weakMinScore = 0.64,
  }) {
    if (!queryVector || queryVector.length === 0) return [];
    const scored = [];
    for (const art of articles) {
      if (art.status === 'archived') continue;
      const vec = articleVectorMap.get(art.id);
      if (!vec) continue;
      if (vec.length !== queryVector.length) {
        throw new Error(
          `Embedding dimension mismatch in similarity search: query=${queryVector.length}, article=${vec.length}. Re-embed workspace with active model.`
        );
      }
      const score = cosineSimilarity(queryVector, vec);
      if (score >= minScore) {
        const rounded = Number(score.toFixed(4));
        scored.push({
          article: art,
          similarityScore: rounded,
          relevanceTier: classifyCandidateRelevance(rounded, {
            strongMinScore,
            weakMinScore: Math.min(weakMinScore, minScore),
          }),
        });
      }
    }
    return scored.sort((a, b) => b.similarityScore - a.similarityScore).slice(0, topK);
  }
}

/**
 * Modular pgvector store contract for Supabase PostgreSQL when VECTOR_STORE=pgvector.
 */
export class PgVectorStore {
  constructor(supabaseAdapter) {
    this.provider = 'pgvector';
    this.supabaseAdapter = supabaseAdapter;
  }

  async ensureTicketEmbeddings() {
    throw new Error('PgVectorStore requires DB_PROVIDER=supabase and pgvector RPC setup.');
  }

  async ensureArticleEmbeddings() {
    throw new Error('PgVectorStore requires DB_PROVIDER=supabase and pgvector RPC setup.');
  }

  searchSimilarArticles() {
    throw new Error('PgVectorStore requires DB_PROVIDER=supabase and pgvector RPC setup.');
  }
}

export function createVectorStore({ config, db }) {
  if (config.vectorStore === 'pgvector' && db.provider === 'supabase') {
    return new PgVectorStore(db);
  }
  return new SqliteVectorStore(db);
}
