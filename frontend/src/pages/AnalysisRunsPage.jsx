import { useCallback, useEffect, useState } from 'react';
import { Play, RefreshCw, RotateCcw } from 'lucide-react';
import { apiFetch } from '../api/client.js';
import { useWorkspace } from '../context/WorkspaceContext.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';

const STATUS_VARIANT = {
  completed: 'success',
  running: 'info',
  queued: 'info',
  failed: 'danger',
  pending: 'neutral',
  skipped: 'warning',
};

const STAGE_LABELS = {
  validate_dataset: 'Validate Imported Data',
  privacy_check: 'Privacy & PII Redaction',
  normalize_and_embed_tickets: 'Analyze Support Questions',
  cluster_topics: 'Group Recurring Topics',
  embed_articles: 'Index Knowledge Base Articles',
  retrieve_candidate_articles: 'Match Relevant Articles',
  evaluate_coverage: 'Assess Coverage Gaps',
  audit_articles: 'Audit Outdated & Conflicting Content',
  calculate_priorities: 'Calculate Priority Scores',
  persist_report: 'Finalize Gap Report',
};

export function AnalysisRunsPage() {
  const { activeWorkspace } = useWorkspace();
  const [runs, setRuns] = useState([]);
  const [selectedRun, setSelectedRun] = useState(null);
  const [starting, setStarting] = useState(false);
  const [forceRun, setForceRun] = useState(false);
  const [error, setError] = useState(null);

  const loadRuns = useCallback(async () => {
    if (!activeWorkspace) return;
    try {
      const res = await apiFetch('/analysis/runs');
      const list = res.runs || [];
      setRuns(list);
      if (list.length > 0) {
        const targetId = selectedRun?.id || list[0].id;
        const detail = await apiFetch(`/analysis/runs/${targetId}`);
        setSelectedRun(detail.run);
      } else {
        setSelectedRun(null);
      }
    } catch (err) {
      setError(err.message);
    }
  }, [activeWorkspace, selectedRun?.id]);

  useEffect(() => {
    loadRuns();
  }, [activeWorkspace]); // eslint-disable-line react-hooks/exhaustive-deps

  // Poll while active run is queued or running
  useEffect(() => {
    const hasActive = runs.some((r) => r.status === 'queued' || r.status === 'running');
    if (!hasActive) return undefined;
    const timer = setInterval(() => {
      loadRuns();
    }, 1000);
    return () => clearInterval(timer);
  }, [runs, loadRuns]);

  async function handleStartRun() {
    setError(null);
    setStarting(true);
    try {
      const res = await apiFetch('/analysis/runs', {
        method: 'POST',
        body: JSON.stringify({ force: forceRun }),
      });
      setSelectedRun(res.run);
      await loadRuns();
    } catch (err) {
      setError(err.message);
    } finally {
      setStarting(false);
    }
  }

  async function handleRetry(runId) {
    setError(null);
    try {
      const res = await apiFetch(`/analysis/runs/${runId}/retry`, { method: 'POST' });
      setSelectedRun(res.run);
      await loadRuns();
    } catch (err) {
      setError(err.message);
    }
  }

  async function selectRun(runId) {
    try {
      const res = await apiFetch(`/analysis/runs/${runId}`);
      setSelectedRun(res.run);
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#0A3323]/12 pb-5">
        <div>
          <h1 className="kv-page-title">Analysis Runs</h1>
          <p className="kv-page-subtitle">
            Execute Knowvera semantic clustering, KB mapping, audit, and priority scoring in the
            background.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-1.5 text-xs text-[#3B5748]">
            <input
              type="checkbox"
              checked={forceRun}
              onChange={(e) => setForceRun(e.target.checked)}
              className="rounded border-[#0A3323]/30 accent-[#0A3323]"
            />
            Force re-run on unchanged dataset
          </label>
          <button
            type="button"
            onClick={loadRuns}
            className="kv-btn-secondary px-3.5 py-2 text-sm"
          >
            <RefreshCw className="h-4 w-4" />
            Refresh
          </button>
          <button
            type="button"
            disabled={starting}
            onClick={handleStartRun}
            className="kv-btn-primary px-4 py-2 text-sm"
          >
            <Play className="h-4 w-4" />
            {starting ? 'Starting...' : 'Run Analysis'}
          </button>
        </div>
      </div>

      {error && <div className="kv-alert-error px-4 py-3 text-sm">{error}</div>}

      <div className="grid gap-6 lg:grid-cols-5">
        <div className="kv-card p-5 lg:col-span-2">
          <h2 className="kv-section-title mb-3">Run History</h2>
          {runs.length === 0 ? (
            <p className="kv-empty-state p-5 text-sm">
              No analysis runs yet. Import tickets and click Run Analysis.
            </p>
          ) : (
            <ul className="space-y-2.5">
              {runs.map((r) => (
                <li key={r.id}>
                  <button
                    type="button"
                    onClick={() => selectRun(r.id)}
                    className={`w-full rounded-xl border p-3.5 text-left transition-colors ${
                      selectedRun?.id === r.id
                        ? 'border-[#839958] bg-[#839958]/10'
                        : 'border-[#0A3323]/14 bg-[#FFFDF7] hover:bg-[#EFECC9]/45'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <StatusBadge label={r.status} variant={STATUS_VARIANT[r.status] || 'neutral'} />
                      <span className="text-[11px] text-[#5C7466]">
                        {r.created_at?.slice(0, 19)}
                      </span>
                    </div>
                    <div className="mt-1.5 text-xs text-[#0A3323]">
                      {r.ticket_count} tickets · {r.article_count} articles
                    </div>
                    {r.completed_at && (
                      <div className="mt-0.5 text-[11px] text-[#5C7466]">
                        Completed {r.completed_at.slice(0, 19)}
                      </div>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="kv-card p-6 lg:col-span-3">
          {!selectedRun ? (
            <p className="text-sm text-[#5C7466]">Select an analysis run to inspect stage details.</p>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#0A3323]/12 pb-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="kv-section-title">Stage Progress</h2>
                    <StatusBadge
                      label={selectedRun.status}
                      variant={STATUS_VARIANT[selectedRun.status] || 'neutral'}
                    />
                  </div>
                  <div className="mt-0.5 text-xs text-[#5C7466]">
                    Started {(selectedRun.started_at || selectedRun.created_at)?.slice(0, 19)}
                  </div>
                </div>
                {selectedRun.status === 'failed' && (
                  <button
                    type="button"
                    onClick={() => handleRetry(selectedRun.id)}
                    className="kv-btn-moss px-3 py-1.5 text-xs"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Retry Failed Run
                  </button>
                )}
              </div>

              {selectedRun.error_message && (
                <div className="kv-alert-error p-3 text-xs">
                  Failure reason: {selectedRun.error_message}
                </div>
              )}

              <div className="space-y-2">
                {(selectedRun.stages || []).map((st) => (
                  <div
                    key={st.id}
                    className="flex items-center justify-between rounded-lg border border-[#0A3323]/12 bg-[#FFFDF7] px-3.5 py-2.5 text-xs"
                  >
                    <div>
                      <span className="mr-2 font-mono text-[#5C7466]">#{st.stage_order}</span>
                      <span className="font-medium text-[#0A3323]">
                        {STAGE_LABELS[st.stage_name] || st.stage_name}
                      </span>
                      {st.error_message && (
                        <div className="mt-0.5 text-[#7E2620]">{st.error_message}</div>
                      )}
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="text-[#5C7466]">{st.items_processed} items</span>
                      <StatusBadge
                        label={st.status}
                        variant={STATUS_VARIANT[st.status] || 'neutral'}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
