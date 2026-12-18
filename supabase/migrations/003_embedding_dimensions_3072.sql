-- Migration 003: Align pgvector columns with gemini-embedding-001 (3072 dimensions)
-- Note: pgvector HNSW supports up to 2000 dims for float4 vector, or up to 4000 dims via halfvec.

DROP INDEX IF EXISTS idx_ticket_embeddings_vec;
DROP INDEX IF EXISTS idx_article_embeddings_vec;

ALTER TABLE ticket_embeddings ALTER COLUMN embedding TYPE VECTOR(3072);
ALTER TABLE article_embeddings ALTER COLUMN embedding TYPE VECTOR(3072);

CREATE INDEX IF NOT EXISTS idx_ticket_embeddings_vec
  ON ticket_embeddings USING hnsw ((embedding::halfvec(3072)) halfvec_cosine_ops);

CREATE INDEX IF NOT EXISTS idx_article_embeddings_vec
  ON article_embeddings USING hnsw ((embedding::halfvec(3072)) halfvec_cosine_ops);
