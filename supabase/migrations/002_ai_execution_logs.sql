-- Migration 002: AI Execution Logs for Multi-Provider Telemetry & Fallback Auditing

CREATE TABLE IF NOT EXISTS ai_execution_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID REFERENCES workspaces(id) ON DELETE CASCADE,
  analysis_run_id UUID REFERENCES analysis_runs(id) ON DELETE SET NULL,
  primary_provider TEXT NOT NULL,
  provider_name TEXT NOT NULL,
  model_name TEXT NOT NULL,
  prompt_key TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  stage_name TEXT NOT NULL,
  executed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  input_tokens INTEGER,
  output_tokens INTEGER,
  total_tokens INTEGER,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  success BOOLEAN NOT NULL DEFAULT FALSE,
  fallback_activated BOOLEAN NOT NULL DEFAULT FALSE,
  error_code TEXT,
  error_message TEXT
);

CREATE INDEX IF NOT EXISTS idx_ai_exec_logs_ws ON ai_execution_logs(workspace_id, executed_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_exec_logs_run ON ai_execution_logs(analysis_run_id);

ALTER TABLE ai_execution_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY ai_execution_logs_ws_select ON ai_execution_logs
  FOR SELECT USING (workspace_id IS NOT NULL AND is_workspace_member(workspace_id));
CREATE POLICY ai_execution_logs_ws_insert ON ai_execution_logs
  FOR INSERT WITH CHECK (workspace_id IS NOT NULL AND is_workspace_member(workspace_id));
