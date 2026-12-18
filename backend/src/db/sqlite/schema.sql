-- Knowledge Gap Detector - Local SQLite Schema (Mirrors 001_initial_schema.sql)
PRAGMA foreign_keys = ON;

-- Local development auth credentials table (replaces Supabase auth.users when AUTH_PROVIDER=local)
CREATE TABLE IF NOT EXISTS local_auth_users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 1. profiles
CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  full_name TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 2. workspaces
CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  description TEXT,
  created_by TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
  settings TEXT NOT NULL DEFAULT '{"similarityThreshold":0.78,"weights":{"frequency":0.5,"severity":0.3,"recency":0.2},"retentionDays":365}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 3. workspace_members
CREATE TABLE IF NOT EXISTS workspace_members (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'reviewer', 'member')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (workspace_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_workspace_members_user ON workspace_members(user_id);
CREATE INDEX IF NOT EXISTS idx_workspace_members_ws ON workspace_members(workspace_id);

-- 4. ticket_imports
CREATE TABLE IF NOT EXISTS ticket_imports (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL CHECK (source_type IN ('csv', 'json', 'api')),
  filename TEXT,
  total_rows INTEGER NOT NULL DEFAULT 0,
  valid_rows INTEGER NOT NULL DEFAULT 0,
  rejected_rows INTEGER NOT NULL DEFAULT 0,
  pii_redacted_count INTEGER NOT NULL DEFAULT 0,
  privacy_summary TEXT NOT NULL DEFAULT '{}',
  rejected_rows_report TEXT NOT NULL DEFAULT '[]',
  is_demo INTEGER NOT NULL DEFAULT 0,
  imported_by TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ticket_imports_ws ON ticket_imports(workspace_id, created_at DESC);

-- 5. support_tickets
CREATE TABLE IF NOT EXISTS support_tickets (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  import_id TEXT REFERENCES ticket_imports(id) ON DELETE SET NULL,
  external_ticket_id TEXT NOT NULL,
  subject_redacted TEXT NOT NULL,
  subject_normalized TEXT NOT NULL,
  pii_flags TEXT NOT NULL DEFAULT '[]',
  category TEXT,
  status TEXT,
  priority TEXT,
  ticket_created_at TEXT NOT NULL,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (workspace_id, external_ticket_id)
);
CREATE INDEX IF NOT EXISTS idx_support_tickets_ws_created ON support_tickets(workspace_id, ticket_created_at DESC);

-- 6. article_imports
CREATE TABLE IF NOT EXISTS article_imports (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL CHECK (source_type IN ('csv', 'json', 'manual', 'zendesk', 'freshdesk', 'intercom')),
  filename TEXT,
  total_rows INTEGER NOT NULL DEFAULT 0,
  valid_rows INTEGER NOT NULL DEFAULT 0,
  rejected_rows INTEGER NOT NULL DEFAULT 0,
  rejected_rows_report TEXT NOT NULL DEFAULT '[]',
  is_demo INTEGER NOT NULL DEFAULT 0,
  imported_by TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_article_imports_ws ON article_imports(workspace_id, created_at DESC);

-- 7. knowledge_articles
CREATE TABLE IF NOT EXISTS knowledge_articles (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  import_id TEXT REFERENCES article_imports(id) ON DELETE SET NULL,
  external_article_id TEXT NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  category TEXT NOT NULL,
  article_url TEXT,
  last_updated TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('published', 'draft', 'archived')),
  owner TEXT,
  version_number INTEGER NOT NULL DEFAULT 1,
  change_history TEXT NOT NULL DEFAULT '[]',
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (workspace_id, external_article_id)
);
CREATE INDEX IF NOT EXISTS idx_knowledge_articles_ws ON knowledge_articles(workspace_id, status);

-- 8. ticket_embeddings
CREATE TABLE IF NOT EXISTS ticket_embeddings (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  ticket_id TEXT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  model_name TEXT NOT NULL,
  embedding TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (ticket_id, model_name)
);
CREATE INDEX IF NOT EXISTS idx_ticket_embeddings_ws ON ticket_embeddings(workspace_id);

-- 9. article_embeddings
CREATE TABLE IF NOT EXISTS article_embeddings (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  article_id TEXT NOT NULL REFERENCES knowledge_articles(id) ON DELETE CASCADE,
  model_name TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  embedding TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (article_id, model_name)
);
CREATE INDEX IF NOT EXISTS idx_article_embeddings_ws ON article_embeddings(workspace_id);

-- 10. analysis_runs
CREATE TABLE IF NOT EXISTS analysis_runs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  triggered_by TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
  ai_provider TEXT NOT NULL,
  model_name TEXT NOT NULL,
  configured_primary_provider TEXT,
  effective_provider TEXT,
  effective_model TEXT,
  primary_success_count INTEGER NOT NULL DEFAULT 0,
  fallback_success_count INTEGER NOT NULL DEFAULT 0,
  failed_attempt_count INTEGER NOT NULL DEFAULT 0,
  total_successful_structured_tasks INTEGER NOT NULL DEFAULT 0,
  fallback_used INTEGER NOT NULL DEFAULT 0,
  embedding_model TEXT NOT NULL,
  similarity_threshold REAL NOT NULL,
  priority_weights TEXT NOT NULL,
  prompt_versions_snapshot TEXT NOT NULL DEFAULT '{}',
  dataset_fingerprint TEXT,
  ticket_count INTEGER NOT NULL DEFAULT 0,
  article_count INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  started_at TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_analysis_runs_ws ON analysis_runs(workspace_id, created_at DESC);

-- 11. analysis_stage_runs
CREATE TABLE IF NOT EXISTS analysis_stage_runs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  analysis_run_id TEXT NOT NULL REFERENCES analysis_runs(id) ON DELETE CASCADE,
  stage_name TEXT NOT NULL,
  stage_order INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'completed', 'failed', 'skipped')),
  items_processed INTEGER NOT NULL DEFAULT 0,
  details TEXT NOT NULL DEFAULT '{}',
  error_message TEXT,
  started_at TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (analysis_run_id, stage_name)
);
CREATE INDEX IF NOT EXISTS idx_analysis_stage_runs_run ON analysis_stage_runs(analysis_run_id, stage_order);

-- 12. topic_clusters
CREATE TABLE IF NOT EXISTS topic_clusters (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  analysis_run_id TEXT NOT NULL REFERENCES analysis_runs(id) ON DELETE CASCADE,
  topic_name TEXT NOT NULL,
  topic_description TEXT NOT NULL,
  representative_questions TEXT NOT NULL DEFAULT '[]',
  relevant_keywords TEXT NOT NULL DEFAULT '[]',
  ticket_frequency INTEGER NOT NULL DEFAULT 0,
  confidence REAL NOT NULL DEFAULT 0,
  is_outlier_bucket INTEGER NOT NULL DEFAULT 0,
  merged_into_cluster_id TEXT REFERENCES topic_clusters(id) ON DELETE SET NULL,
  merge_status TEXT NOT NULL DEFAULT 'active' CHECK (merge_status IN ('active', 'merged_source', 'merged_target')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_topic_clusters_run ON topic_clusters(analysis_run_id);

-- 13. cluster_ticket_links
CREATE TABLE IF NOT EXISTS cluster_ticket_links (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  cluster_id TEXT NOT NULL REFERENCES topic_clusters(id) ON DELETE CASCADE,
  ticket_id TEXT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  similarity_score REAL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (cluster_id, ticket_id)
);
CREATE INDEX IF NOT EXISTS idx_cluster_ticket_links_cluster ON cluster_ticket_links(cluster_id);
CREATE INDEX IF NOT EXISTS idx_cluster_ticket_links_ticket ON cluster_ticket_links(ticket_id);

-- 14. article_mappings
CREATE TABLE IF NOT EXISTS article_mappings (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  analysis_run_id TEXT NOT NULL REFERENCES analysis_runs(id) ON DELETE CASCADE,
  cluster_id TEXT NOT NULL REFERENCES topic_clusters(id) ON DELETE CASCADE,
  article_id TEXT REFERENCES knowledge_articles(id) ON DELETE SET NULL,
  similarity_score REAL NOT NULL DEFAULT 0,
  relevance_tier TEXT NOT NULL DEFAULT 'weak_candidate' CHECK (relevance_tier IN ('strong_candidate', 'weak_candidate', 'no_relevant_candidate')),
  coverage_status TEXT NOT NULL CHECK (coverage_status IN ('COVERED', 'PARTIALLY_COVERED', 'MISSING', 'NEEDS_REVIEW')),
  original_ai_status TEXT CHECK (original_ai_status IN ('COVERED', 'PARTIALLY_COVERED', 'MISSING', 'NEEDS_REVIEW')),
  validation_reasons TEXT NOT NULL DEFAULT '[]',
  explanation TEXT NOT NULL,
  missing_information TEXT NOT NULL DEFAULT '[]',
  supporting_evidence TEXT NOT NULL DEFAULT '[]',
  model_confidence REAL NOT NULL DEFAULT 0,
  is_primary INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_article_mappings_run ON article_mappings(analysis_run_id);
CREATE INDEX IF NOT EXISTS idx_article_mappings_cluster ON article_mappings(cluster_id);

-- 14b. cluster_merge_suggestions (Human-controlled cluster merge workflow)
CREATE TABLE IF NOT EXISTS cluster_merge_suggestions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  analysis_run_id TEXT NOT NULL REFERENCES analysis_runs(id) ON DELETE CASCADE,
  source_cluster_id TEXT NOT NULL REFERENCES topic_clusters(id) ON DELETE CASCADE,
  target_cluster_id TEXT NOT NULL REFERENCES topic_clusters(id) ON DELETE CASCADE,
  suggestion_reason TEXT NOT NULL,
  similarity_score REAL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  reviewed_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  reviewed_at TEXT,
  review_comment TEXT,
  merged_cluster_id TEXT REFERENCES topic_clusters(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (analysis_run_id, source_cluster_id, target_cluster_id)
);
CREATE INDEX IF NOT EXISTS idx_cluster_merge_suggestions_run ON cluster_merge_suggestions(analysis_run_id, status);

-- 15. knowledge_gaps
CREATE TABLE IF NOT EXISTS knowledge_gaps (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  analysis_run_id TEXT NOT NULL REFERENCES analysis_runs(id) ON DELETE CASCADE,
  cluster_id TEXT REFERENCES topic_clusters(id) ON DELETE CASCADE,
  article_id TEXT REFERENCES knowledge_articles(id) ON DELETE SET NULL,
  gap_type TEXT NOT NULL CHECK (gap_type IN ('coverage_gap', 'outdated_article', 'contradiction', 'overlap')),
  coverage_status TEXT CHECK (coverage_status IN ('COVERED', 'PARTIALLY_COVERED', 'MISSING', 'NEEDS_REVIEW')),
  maintenance_category TEXT CHECK (maintenance_category IN ('age_based_suggestion', 'potential_inconsistency', 'evidence_backed_contradiction', 'confirmed_outdated', 'duplicate_overlap')),
  frequency_score REAL NOT NULL DEFAULT 0,
  severity_score REAL NOT NULL DEFAULT 0,
  recency_score REAL NOT NULL DEFAULT 0,
  priority_score REAL NOT NULL DEFAULT 0,
  priority_reason TEXT NOT NULL,
  recommended_action TEXT NOT NULL,
  evidence TEXT NOT NULL DEFAULT '[]',
  review_status TEXT NOT NULL DEFAULT 'pending' CHECK (review_status IN ('pending', 'approved', 'rejected', 'reclassified')),
  human_classification TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_knowledge_gaps_run_prio ON knowledge_gaps(analysis_run_id, priority_score DESC);

-- 16. review_decisions
CREATE TABLE IF NOT EXISTS review_decisions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  knowledge_gap_id TEXT NOT NULL REFERENCES knowledge_gaps(id) ON DELETE CASCADE,
  article_id TEXT REFERENCES knowledge_articles(id) ON DELETE SET NULL,
  reviewer_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
  decision TEXT NOT NULL CHECK (decision IN ('approved', 'rejected', 'reclassified', 'comment')),
  previous_classification TEXT,
  updated_classification TEXT,
  comments TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_review_decisions_gap ON review_decisions(knowledge_gap_id, created_at DESC);

-- 17. article_briefs
CREATE TABLE IF NOT EXISTS article_briefs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  knowledge_gap_id TEXT NOT NULL REFERENCES knowledge_gaps(id) ON DELETE CASCADE,
  target_article_id TEXT REFERENCES knowledge_articles(id) ON DELETE SET NULL,
  brief_type TEXT NOT NULL CHECK (brief_type IN ('new_article', 'update_existing')),
  title TEXT NOT NULL,
  problem_statement TEXT NOT NULL,
  target_intent TEXT NOT NULL,
  example_questions TEXT NOT NULL DEFAULT '[]',
  outline TEXT NOT NULL DEFAULT '[]',
  headings TEXT NOT NULL DEFAULT '[]',
  missing_information TEXT NOT NULL DEFAULT '[]',
  related_articles TEXT NOT NULL DEFAULT '[]',
  ticket_evidence TEXT NOT NULL DEFAULT '[]',
  keywords TEXT NOT NULL DEFAULT '[]',
  content_owner TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'rejected', 'published')),
  prompt_version TEXT,
  approved_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  approved_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_article_briefs_ws ON article_briefs(workspace_id, status);

-- 18. article_publications
CREATE TABLE IF NOT EXISTS article_publications (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  brief_id TEXT REFERENCES article_briefs(id) ON DELETE SET NULL,
  article_id TEXT REFERENCES knowledge_articles(id) ON DELETE SET NULL,
  cluster_id TEXT REFERENCES topic_clusters(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  published_at TEXT NOT NULL,
  published_by TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_article_publications_ws ON article_publications(workspace_id, published_at DESC);

-- 19. ticket_metrics
CREATE TABLE IF NOT EXISTS ticket_metrics (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  publication_id TEXT NOT NULL REFERENCES article_publications(id) ON DELETE CASCADE,
  cluster_id TEXT REFERENCES topic_clusters(id) ON DELETE SET NULL,
  window_days INTEGER NOT NULL,
  before_count INTEGER NOT NULL,
  after_count INTEGER NOT NULL,
  absolute_change INTEGER NOT NULL,
  percentage_change REAL,
  is_complete_window INTEGER NOT NULL DEFAULT 0,
  before_start TEXT NOT NULL,
  before_end TEXT NOT NULL,
  after_start TEXT NOT NULL,
  after_end TEXT NOT NULL,
  caveat_note TEXT NOT NULL,
  computed_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ticket_metrics_pub ON ticket_metrics(publication_id, computed_at DESC);

-- 20. prompt_versions
CREATE TABLE IF NOT EXISTS prompt_versions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
  prompt_key TEXT NOT NULL CHECK (prompt_key IN ('topic_clustering', 'article_coverage', 'contradiction_staleness', 'article_brief')),
  version TEXT NOT NULL,
  name TEXT NOT NULL,
  system_instruction TEXT NOT NULL,
  user_template TEXT NOT NULL,
  input_schema TEXT NOT NULL,
  output_schema TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_prompt_versions_key ON prompt_versions(prompt_key, is_active);

-- 21. audit_logs
CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
  actor_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  metadata TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_ws ON audit_logs(workspace_id, created_at DESC);

-- 22. ai_execution_logs (Multi-provider telemetry, token usage, latency & fallback tracking)
CREATE TABLE IF NOT EXISTS ai_execution_logs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
  analysis_run_id TEXT REFERENCES analysis_runs(id) ON DELETE SET NULL,
  primary_provider TEXT NOT NULL,
  provider_name TEXT NOT NULL,
  model_name TEXT NOT NULL,
  prompt_key TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  stage_name TEXT NOT NULL,
  executed_at TEXT NOT NULL DEFAULT (datetime('now')),
  input_tokens INTEGER,
  output_tokens INTEGER,
  total_tokens INTEGER,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  success INTEGER NOT NULL DEFAULT 0,
  fallback_activated INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  error_message TEXT
);
CREATE INDEX IF NOT EXISTS idx_ai_exec_logs_ws ON ai_execution_logs(workspace_id, executed_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_exec_logs_run ON ai_execution_logs(analysis_run_id);
