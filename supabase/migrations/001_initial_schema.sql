-- Knowledge Gap Detector - Supabase PostgreSQL Initial Schema
-- Compatible with Supabase Auth, pgvector, and Row Level Security (RLS)

CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "vector";

-- 1. profiles (mirrors auth.users)
CREATE TABLE IF NOT EXISTS profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL UNIQUE,
  full_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. workspaces
CREATE TABLE IF NOT EXISTS workspaces (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  description TEXT,
  created_by UUID NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
  settings JSONB NOT NULL DEFAULT '{
    "similarityThreshold": 0.78,
    "weights": { "frequency": 0.50, "severity": 0.30, "recency": 0.20 },
    "retentionDays": 365
  }'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. workspace_members
CREATE TABLE IF NOT EXISTS workspace_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'reviewer', 'member')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (workspace_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_workspace_members_user ON workspace_members(user_id);
CREATE INDEX IF NOT EXISTS idx_workspace_members_ws ON workspace_members(workspace_id);

-- 4. ticket_imports
CREATE TABLE IF NOT EXISTS ticket_imports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL CHECK (source_type IN ('csv', 'json', 'api')),
  filename TEXT,
  total_rows INTEGER NOT NULL DEFAULT 0,
  valid_rows INTEGER NOT NULL DEFAULT 0,
  rejected_rows INTEGER NOT NULL DEFAULT 0,
  pii_redacted_count INTEGER NOT NULL DEFAULT 0,
  privacy_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  rejected_rows_report JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  imported_by UUID NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ticket_imports_ws ON ticket_imports(workspace_id, created_at DESC);

-- 5. support_tickets
CREATE TABLE IF NOT EXISTS support_tickets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  import_id UUID REFERENCES ticket_imports(id) ON DELETE SET NULL,
  external_ticket_id TEXT NOT NULL,
  subject_redacted TEXT NOT NULL,
  subject_normalized TEXT NOT NULL,
  pii_flags JSONB NOT NULL DEFAULT '[]'::jsonb,
  category TEXT,
  status TEXT,
  priority TEXT,
  ticket_created_at TIMESTAMPTZ NOT NULL,
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (workspace_id, external_ticket_id)
);
CREATE INDEX IF NOT EXISTS idx_support_tickets_ws_created ON support_tickets(workspace_id, ticket_created_at DESC);

-- 6. article_imports
CREATE TABLE IF NOT EXISTS article_imports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL CHECK (source_type IN ('csv', 'json', 'manual', 'zendesk', 'freshdesk', 'intercom')),
  filename TEXT,
  total_rows INTEGER NOT NULL DEFAULT 0,
  valid_rows INTEGER NOT NULL DEFAULT 0,
  rejected_rows INTEGER NOT NULL DEFAULT 0,
  rejected_rows_report JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  imported_by UUID NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_article_imports_ws ON article_imports(workspace_id, created_at DESC);

-- 7. knowledge_articles
CREATE TABLE IF NOT EXISTS knowledge_articles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  import_id UUID REFERENCES article_imports(id) ON DELETE SET NULL,
  external_article_id TEXT NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  category TEXT NOT NULL,
  article_url TEXT,
  last_updated TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('published', 'draft', 'archived')),
  owner TEXT,
  version_number INTEGER NOT NULL DEFAULT 1,
  change_history JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (workspace_id, external_article_id)
);
CREATE INDEX IF NOT EXISTS idx_knowledge_articles_ws ON knowledge_articles(workspace_id, status);

-- 8. ticket_embeddings
CREATE TABLE IF NOT EXISTS ticket_embeddings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  ticket_id UUID NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  model_name TEXT NOT NULL,
  embedding VECTOR(768) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (ticket_id, model_name)
);
CREATE INDEX IF NOT EXISTS idx_ticket_embeddings_ws ON ticket_embeddings(workspace_id);
CREATE INDEX IF NOT EXISTS idx_ticket_embeddings_vec ON ticket_embeddings USING hnsw (embedding vector_cosine_ops);

-- 9. article_embeddings
CREATE TABLE IF NOT EXISTS article_embeddings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  article_id UUID NOT NULL REFERENCES knowledge_articles(id) ON DELETE CASCADE,
  model_name TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  embedding VECTOR(768) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (article_id, model_name)
);
CREATE INDEX IF NOT EXISTS idx_article_embeddings_ws ON article_embeddings(workspace_id);
CREATE INDEX IF NOT EXISTS idx_article_embeddings_vec ON article_embeddings USING hnsw (embedding vector_cosine_ops);

-- 10. analysis_runs
CREATE TABLE IF NOT EXISTS analysis_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  triggered_by UUID NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
  ai_provider TEXT NOT NULL,
  model_name TEXT NOT NULL,
  embedding_model TEXT NOT NULL,
  similarity_threshold DOUBLE PRECISION NOT NULL,
  priority_weights JSONB NOT NULL,
  prompt_versions_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  dataset_fingerprint TEXT,
  ticket_count INTEGER NOT NULL DEFAULT 0,
  article_count INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_analysis_runs_ws ON analysis_runs(workspace_id, created_at DESC);

-- 11. analysis_stage_runs
CREATE TABLE IF NOT EXISTS analysis_stage_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  analysis_run_id UUID NOT NULL REFERENCES analysis_runs(id) ON DELETE CASCADE,
  stage_name TEXT NOT NULL,
  stage_order INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'completed', 'failed', 'skipped')),
  items_processed INTEGER NOT NULL DEFAULT 0,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_message TEXT,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (analysis_run_id, stage_name)
);
CREATE INDEX IF NOT EXISTS idx_analysis_stage_runs_run ON analysis_stage_runs(analysis_run_id, stage_order);

-- 12. topic_clusters
CREATE TABLE IF NOT EXISTS topic_clusters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  analysis_run_id UUID NOT NULL REFERENCES analysis_runs(id) ON DELETE CASCADE,
  topic_name TEXT NOT NULL,
  topic_description TEXT NOT NULL,
  representative_questions JSONB NOT NULL DEFAULT '[]'::jsonb,
  relevant_keywords JSONB NOT NULL DEFAULT '[]'::jsonb,
  ticket_frequency INTEGER NOT NULL DEFAULT 0,
  confidence DOUBLE PRECISION NOT NULL DEFAULT 0,
  is_outlier_bucket BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_topic_clusters_run ON topic_clusters(analysis_run_id);

-- 13. cluster_ticket_links
CREATE TABLE IF NOT EXISTS cluster_ticket_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  cluster_id UUID NOT NULL REFERENCES topic_clusters(id) ON DELETE CASCADE,
  ticket_id UUID NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  similarity_score DOUBLE PRECISION,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (cluster_id, ticket_id)
);
CREATE INDEX IF NOT EXISTS idx_cluster_ticket_links_cluster ON cluster_ticket_links(cluster_id);
CREATE INDEX IF NOT EXISTS idx_cluster_ticket_links_ticket ON cluster_ticket_links(ticket_id);

-- 14. article_mappings
CREATE TABLE IF NOT EXISTS article_mappings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  analysis_run_id UUID NOT NULL REFERENCES analysis_runs(id) ON DELETE CASCADE,
  cluster_id UUID NOT NULL REFERENCES topic_clusters(id) ON DELETE CASCADE,
  article_id UUID REFERENCES knowledge_articles(id) ON DELETE SET NULL,
  similarity_score DOUBLE PRECISION NOT NULL DEFAULT 0,
  coverage_status TEXT NOT NULL CHECK (coverage_status IN ('COVERED', 'PARTIALLY_COVERED', 'MISSING', 'NEEDS_REVIEW')),
  explanation TEXT NOT NULL,
  missing_information JSONB NOT NULL DEFAULT '[]'::jsonb,
  supporting_evidence JSONB NOT NULL DEFAULT '[]'::jsonb,
  model_confidence DOUBLE PRECISION NOT NULL DEFAULT 0,
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_article_mappings_run ON article_mappings(analysis_run_id);
CREATE INDEX IF NOT EXISTS idx_article_mappings_cluster ON article_mappings(cluster_id);

-- 15. knowledge_gaps
CREATE TABLE IF NOT EXISTS knowledge_gaps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  analysis_run_id UUID NOT NULL REFERENCES analysis_runs(id) ON DELETE CASCADE,
  cluster_id UUID REFERENCES topic_clusters(id) ON DELETE CASCADE,
  article_id UUID REFERENCES knowledge_articles(id) ON DELETE SET NULL,
  gap_type TEXT NOT NULL CHECK (gap_type IN ('coverage_gap', 'outdated_article', 'contradiction', 'overlap')),
  coverage_status TEXT CHECK (coverage_status IN ('COVERED', 'PARTIALLY_COVERED', 'MISSING', 'NEEDS_REVIEW')),
  maintenance_category TEXT CHECK (maintenance_category IN ('age_based_suggestion', 'potential_inconsistency', 'evidence_backed_contradiction', 'confirmed_outdated', 'duplicate_overlap')),
  frequency_score DOUBLE PRECISION NOT NULL DEFAULT 0,
  severity_score DOUBLE PRECISION NOT NULL DEFAULT 0,
  recency_score DOUBLE PRECISION NOT NULL DEFAULT 0,
  priority_score DOUBLE PRECISION NOT NULL DEFAULT 0,
  priority_reason TEXT NOT NULL,
  recommended_action TEXT NOT NULL,
  evidence JSONB NOT NULL DEFAULT '[]'::jsonb,
  review_status TEXT NOT NULL DEFAULT 'pending' CHECK (review_status IN ('pending', 'approved', 'rejected', 'reclassified')),
  human_classification TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_knowledge_gaps_run_prio ON knowledge_gaps(analysis_run_id, priority_score DESC);

-- 16. review_decisions
CREATE TABLE IF NOT EXISTS review_decisions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  knowledge_gap_id UUID NOT NULL REFERENCES knowledge_gaps(id) ON DELETE CASCADE,
  article_id UUID REFERENCES knowledge_articles(id) ON DELETE SET NULL,
  reviewer_id UUID NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
  decision TEXT NOT NULL CHECK (decision IN ('approved', 'rejected', 'reclassified', 'comment')),
  previous_classification TEXT,
  updated_classification TEXT,
  comments TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_review_decisions_gap ON review_decisions(knowledge_gap_id, created_at DESC);

-- 17. article_briefs
CREATE TABLE IF NOT EXISTS article_briefs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  knowledge_gap_id UUID NOT NULL REFERENCES knowledge_gaps(id) ON DELETE CASCADE,
  target_article_id UUID REFERENCES knowledge_articles(id) ON DELETE SET NULL,
  brief_type TEXT NOT NULL CHECK (brief_type IN ('new_article', 'update_existing')),
  title TEXT NOT NULL,
  problem_statement TEXT NOT NULL,
  target_intent TEXT NOT NULL,
  example_questions JSONB NOT NULL DEFAULT '[]'::jsonb,
  outline JSONB NOT NULL DEFAULT '[]'::jsonb,
  headings JSONB NOT NULL DEFAULT '[]'::jsonb,
  missing_information JSONB NOT NULL DEFAULT '[]'::jsonb,
  related_articles JSONB NOT NULL DEFAULT '[]'::jsonb,
  ticket_evidence JSONB NOT NULL DEFAULT '[]'::jsonb,
  keywords JSONB NOT NULL DEFAULT '[]'::jsonb,
  content_owner TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'rejected', 'published')),
  prompt_version TEXT,
  approved_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_article_briefs_ws ON article_briefs(workspace_id, status);

-- 18. article_publications
CREATE TABLE IF NOT EXISTS article_publications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  brief_id UUID REFERENCES article_briefs(id) ON DELETE SET NULL,
  article_id UUID REFERENCES knowledge_articles(id) ON DELETE SET NULL,
  cluster_id UUID REFERENCES topic_clusters(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  published_at TIMESTAMPTZ NOT NULL,
  published_by UUID NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_article_publications_ws ON article_publications(workspace_id, published_at DESC);

-- 19. ticket_metrics
CREATE TABLE IF NOT EXISTS ticket_metrics (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  publication_id UUID NOT NULL REFERENCES article_publications(id) ON DELETE CASCADE,
  cluster_id UUID REFERENCES topic_clusters(id) ON DELETE SET NULL,
  window_days INTEGER NOT NULL,
  before_count INTEGER NOT NULL,
  after_count INTEGER NOT NULL,
  absolute_change INTEGER NOT NULL,
  percentage_change DOUBLE PRECISION,
  is_complete_window BOOLEAN NOT NULL DEFAULT FALSE,
  before_start TIMESTAMPTZ NOT NULL,
  before_end TIMESTAMPTZ NOT NULL,
  after_start TIMESTAMPTZ NOT NULL,
  after_end TIMESTAMPTZ NOT NULL,
  caveat_note TEXT NOT NULL,
  computed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ticket_metrics_pub ON ticket_metrics(publication_id, computed_at DESC);

-- 20. prompt_versions
CREATE TABLE IF NOT EXISTS prompt_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID REFERENCES workspaces(id) ON DELETE CASCADE,
  prompt_key TEXT NOT NULL CHECK (prompt_key IN ('topic_clustering', 'article_coverage', 'contradiction_staleness', 'article_brief')),
  version TEXT NOT NULL,
  name TEXT NOT NULL,
  system_instruction TEXT NOT NULL,
  user_template TEXT NOT NULL,
  input_schema JSONB NOT NULL,
  output_schema JSONB NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_prompt_versions_key ON prompt_versions(prompt_key, is_active);

-- 21. audit_logs
CREATE TABLE IF NOT EXISTS audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID REFERENCES workspaces(id) ON DELETE CASCADE,
  actor_id UUID REFERENCES profiles(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id UUID,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_ws ON audit_logs(workspace_id, created_at DESC);

-- ============================================================================
-- ROW LEVEL SECURITY (RLS)
-- ============================================================================

CREATE OR REPLACE FUNCTION is_workspace_member(ws_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1 FROM workspace_members
    WHERE workspace_id = ws_id AND user_id = auth.uid()
  );
$$;

ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE ticket_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE article_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE knowledge_articles ENABLE ROW LEVEL SECURITY;
ALTER TABLE ticket_embeddings ENABLE ROW LEVEL SECURITY;
ALTER TABLE article_embeddings ENABLE ROW LEVEL SECURITY;
ALTER TABLE analysis_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE analysis_stage_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE topic_clusters ENABLE ROW LEVEL SECURITY;
ALTER TABLE cluster_ticket_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE article_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE knowledge_gaps ENABLE ROW LEVEL SECURITY;
ALTER TABLE review_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE article_briefs ENABLE ROW LEVEL SECURITY;
ALTER TABLE article_publications ENABLE ROW LEVEL SECURITY;
ALTER TABLE ticket_metrics ENABLE ROW LEVEL SECURITY;
ALTER TABLE prompt_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY profiles_self_select ON profiles FOR SELECT USING (id = auth.uid());
CREATE POLICY profiles_self_update ON profiles FOR UPDATE USING (id = auth.uid());

CREATE POLICY workspaces_member_select ON workspaces FOR SELECT USING (is_workspace_member(id));
CREATE POLICY workspaces_owner_insert ON workspaces FOR INSERT WITH CHECK (created_by = auth.uid());
CREATE POLICY workspaces_member_update ON workspaces FOR UPDATE USING (is_workspace_member(id));

CREATE POLICY workspace_members_select ON workspace_members FOR SELECT USING (is_workspace_member(workspace_id));
CREATE POLICY workspace_members_insert ON workspace_members FOR INSERT WITH CHECK (user_id = auth.uid() OR is_workspace_member(workspace_id));

-- Workspace-scoped table policies
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'ticket_imports', 'support_tickets', 'article_imports', 'knowledge_articles',
    'ticket_embeddings', 'article_embeddings', 'analysis_runs', 'analysis_stage_runs',
    'topic_clusters', 'cluster_ticket_links', 'article_mappings', 'knowledge_gaps',
    'review_decisions', 'article_briefs', 'article_publications', 'ticket_metrics', 'audit_logs'
  ]
  LOOP
    EXECUTE format('CREATE POLICY %I_ws_select ON %I FOR SELECT USING (is_workspace_member(workspace_id))', tbl, tbl);
    EXECUTE format('CREATE POLICY %I_ws_insert ON %I FOR INSERT WITH CHECK (is_workspace_member(workspace_id))', tbl, tbl);
    EXECUTE format('CREATE POLICY %I_ws_update ON %I FOR UPDATE USING (is_workspace_member(workspace_id))', tbl, tbl);
    EXECUTE format('CREATE POLICY %I_ws_delete ON %I FOR DELETE USING (is_workspace_member(workspace_id))', tbl, tbl);
  END LOOP;
END $$;

CREATE POLICY prompt_versions_read ON prompt_versions FOR SELECT USING (workspace_id IS NULL OR is_workspace_member(workspace_id));
CREATE POLICY prompt_versions_write ON prompt_versions FOR ALL USING (workspace_id IS NOT NULL AND is_workspace_member(workspace_id));
