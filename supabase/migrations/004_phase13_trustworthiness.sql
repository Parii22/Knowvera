-- Migration 004: Phase 13 Analysis Trustworthiness, Provider Attribution, Semantic Guardrails & Human Cluster Merges

ALTER TABLE analysis_runs
  ADD COLUMN IF NOT EXISTS configured_primary_provider TEXT,
  ADD COLUMN IF NOT EXISTS effective_provider TEXT,
  ADD COLUMN IF NOT EXISTS effective_model TEXT,
  ADD COLUMN IF NOT EXISTS primary_success_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS fallback_success_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS failed_attempt_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_successful_structured_tasks INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS fallback_used BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE topic_clusters
  ADD COLUMN IF NOT EXISTS merged_into_cluster_id UUID REFERENCES topic_clusters(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS merge_status TEXT NOT NULL DEFAULT 'active'
    CHECK (merge_status IN ('active', 'merged_source', 'merged_target'));

ALTER TABLE article_mappings
  ADD COLUMN IF NOT EXISTS relevance_tier TEXT NOT NULL DEFAULT 'weak_candidate'
    CHECK (relevance_tier IN ('strong_candidate', 'weak_candidate', 'no_relevant_candidate')),
  ADD COLUMN IF NOT EXISTS original_ai_status TEXT
    CHECK (original_ai_status IN ('COVERED', 'PARTIALLY_COVERED', 'MISSING', 'NEEDS_REVIEW')),
  ADD COLUMN IF NOT EXISTS validation_reasons JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS cluster_merge_suggestions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  analysis_run_id UUID NOT NULL REFERENCES analysis_runs(id) ON DELETE CASCADE,
  source_cluster_id UUID NOT NULL REFERENCES topic_clusters(id) ON DELETE CASCADE,
  target_cluster_id UUID NOT NULL REFERENCES topic_clusters(id) ON DELETE CASCADE,
  suggestion_reason TEXT NOT NULL,
  similarity_score NUMERIC(5,4),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  reviewed_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  review_comment TEXT,
  merged_cluster_id UUID REFERENCES topic_clusters(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (analysis_run_id, source_cluster_id, target_cluster_id)
);

CREATE INDEX IF NOT EXISTS idx_cluster_merge_suggestions_run
  ON cluster_merge_suggestions(analysis_run_id, status);

ALTER TABLE cluster_merge_suggestions ENABLE ROW LEVEL SECURITY;

CREATE POLICY cluster_merge_suggestions_ws_all ON cluster_merge_suggestions
  FOR ALL USING (is_workspace_member(workspace_id))
  WITH CHECK (is_workspace_member(workspace_id));
