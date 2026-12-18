import { useEffect, useState } from 'react';
import { apiFetch } from '../api/client.js';
import { useWorkspace } from '../context/WorkspaceContext.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';
import { stripDemoLabels } from '../utils/displayText.js';

export function TopicClustersPage() {
  const { activeWorkspace } = useWorkspace();
  const [runs, setRuns] = useState([]);
  const [selectedRunId, setSelectedRunId] = useState('');
  const [clusters, setClusters] = useState([]);
  const [mergeSuggestions, setMergeSuggestions] = useState([]);
  const [mergeCommentById, setMergeCommentById] = useState({});
  const [mergeNameById, setMergeNameById] = useState({});
  const [submittingMergeId, setSubmittingMergeId] = useState(null);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!activeWorkspace) return;
    apiFetch('/analysis/runs')
      .then((res) => {
        const completed = (res.runs || []).filter((r) => r.status === 'completed');
        setRuns(completed);
        if (completed.length > 0) setSelectedRunId(completed[0].id);
        else setLoading(false);
      })
      .catch((err) => {
        setError(err.message);
        setLoading(false);
      });
  }, [activeWorkspace]);

  useEffect(() => {
    if (!activeWorkspace || !selectedRunId) return;
    setLoading(true);
    Promise.all([
      apiFetch(`/analysis/clusters?runId=${encodeURIComponent(selectedRunId)}`),
      apiFetch(`/analysis/cluster-merges?runId=${encodeURIComponent(selectedRunId)}`),
    ])
      .then(([clusterRes, mergeRes]) => {
        setClusters(clusterRes.clusters || []);
        setMergeSuggestions(mergeRes.suggestions || []);
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, [activeWorkspace, selectedRunId]);

  async function handleMergeDecision(suggestionId, decision) {
    setError(null);
    setSubmittingMergeId(suggestionId);
    try {
      const res = await apiFetch(`/analysis/cluster-merges/${suggestionId}/decision`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          comment: mergeCommentById[suggestionId] || '',
          mergedTopicName: mergeNameById[suggestionId] || null,
        }),
      });
      setMergeSuggestions(res.suggestions || []);
      const clusterRes = await apiFetch(
        `/analysis/clusters?runId=${encodeURIComponent(selectedRunId)}`
      );
      setClusters(clusterRes.clusters || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmittingMergeId(null);
    }
  }

  const filtered = clusters.filter((c) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      c.topic_name.toLowerCase().includes(q) ||
      c.topic_description.toLowerCase().includes(q) ||
      (c.representative_questions || []).some((rq) => rq.toLowerCase().includes(q))
    );
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#0A3323]/12 pb-5">
        <div>
          <h1 className="kv-page-title">Topic Clusters</h1>
          <p className="kv-page-subtitle">
            Semantic ticket groups, representative anonymized questions, and linked candidate KB
            articles.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter topics..."
            className="kv-input px-3 py-1.5 text-sm"
          />
          {runs.length > 0 && (
            <select
              value={selectedRunId}
              onChange={(e) => setSelectedRunId(e.target.value)}
              className="kv-input px-3 py-1.5 text-sm"
            >
              {runs.map((r) => (
                <option key={r.id} value={r.id}>
                  Run {r.created_at?.slice(0, 19)} ({r.ticket_count} tickets)
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {error && <div className="kv-alert-error px-4 py-3 text-sm">{error}</div>}

      {!loading && mergeSuggestions.length > 0 && (
        <div className="rounded-2xl border border-[#D3968C]/55 bg-[#D3968C]/12 p-5 space-y-3">
          <div>
            <h2 className="kv-section-title">
              Human-Controlled Cluster Merge Suggestions (
              {mergeSuggestions.filter((s) => s.status === 'pending').length} pending)
            </h2>
            <p className="text-xs text-[#3B5748]">
              Clusters are never merged automatically. Approve only when customer intent is
              genuinely equivalent; original cluster records and audit history remain preserved.
            </p>
          </div>
          <div className="space-y-3">
            {mergeSuggestions.map((s) => (
              <div key={s.id} className="kv-card p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge
                      label={s.status.toUpperCase()}
                      variant={
                        s.status === 'approved'
                          ? 'success'
                          : s.status === 'rejected'
                            ? 'neutral'
                            : 'warning'
                      }
                    />
                    <span className="text-sm font-semibold text-[#0A3323]">
                      {s.target_cluster?.topic_name} + {s.source_cluster?.topic_name}
                    </span>
                  </div>
                  {s.similarity_score != null && (
                    <span className="text-xs text-[#5C7466]">
                      Topic Overlap: {Math.round(Number(s.similarity_score) * 100)}%
                    </span>
                  )}
                </div>

                <p className="text-xs text-[#3B5748]">{s.suggestion_reason}</p>

                <div className="grid gap-3 md:grid-cols-2 text-xs">
                  {[s.target_cluster, s.source_cluster].map(
                    (c, idx) =>
                      c && (
                        <div key={c.id || idx} className="kv-card-subtle p-3">
                          <div className="font-semibold text-[#0A3323]">
                            {c.topic_name} ({c.ticket_frequency} tickets)
                          </div>
                          <ul className="mt-1.5 space-y-1 text-[#3B5748]">
                            {(c.sample_tickets || []).slice(0, 3).map((t) => (
                              <li key={t.id}>
                                <span className="font-mono text-[#5C7466]">
                                  {stripDemoLabels(t.external_ticket_id)}:
                                </span>{' '}
                                {t.subject_redacted}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )
                  )}
                </div>

                {s.status === 'pending' ? (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <input
                      type="text"
                      placeholder="Optional merged topic name..."
                      value={mergeNameById[s.id] || ''}
                      onChange={(e) =>
                        setMergeNameById((prev) => ({ ...prev, [s.id]: e.target.value }))
                      }
                      className="kv-input min-w-[200px] flex-1 px-2.5 py-1.5 text-xs"
                    />
                    <input
                      type="text"
                      placeholder="Review note (optional)..."
                      value={mergeCommentById[s.id] || ''}
                      onChange={(e) =>
                        setMergeCommentById((prev) => ({ ...prev, [s.id]: e.target.value }))
                      }
                      className="kv-input min-w-[200px] flex-1 px-2.5 py-1.5 text-xs"
                    />
                    <button
                      type="button"
                      disabled={submittingMergeId === s.id}
                      onClick={() => handleMergeDecision(s.id, 'approved')}
                      className="kv-btn-primary px-3.5 py-1.5 text-xs"
                    >
                      Approve Merge
                    </button>
                    <button
                      type="button"
                      disabled={submittingMergeId === s.id}
                      onClick={() => handleMergeDecision(s.id, 'rejected')}
                      className="kv-btn-secondary px-3.5 py-1.5 text-xs"
                    >
                      Keep Separate (Reject)
                    </button>
                  </div>
                ) : (
                  <div className="text-xs text-[#5C7466]">
                    Reviewed {s.reviewed_at || ''}{' '}
                    {s.review_comment ? `— Note: ${s.review_comment}` : ''}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {loading ? (
        <p className="text-sm text-[#5C7466]">Loading topic clusters...</p>
      ) : filtered.length === 0 ? (
        <div className="kv-empty-state p-8 text-center text-sm">
          No topic clusters found. Run a Knowvera analysis after importing support tickets.
        </div>
      ) : (
        <div className="space-y-4">
          {filtered.map((cluster) => (
            <div key={cluster.id} className="kv-card p-6 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="kv-section-title">{cluster.topic_name}</h2>
                    <StatusBadge label={`${cluster.ticket_frequency} tickets`} variant="info" />
                    <StatusBadge
                      label={`Confidence ${Math.round((cluster.confidence || 0) * 100)}%`}
                      variant="neutral"
                    />
                    {cluster.is_outlier_bucket && (
                      <StatusBadge label="Outlier / Ambiguous" variant="warning" />
                    )}
                    {cluster.merge_status === 'merged_target' && (
                      <StatusBadge label="Consolidated Merge" variant="success" />
                    )}
                    {cluster.merge_status === 'merged_source' && (
                      <StatusBadge label="Merged Source (Preserved)" variant="neutral" />
                    )}
                  </div>
                  <p className="mt-1 text-sm text-[#3B5748]">{cluster.topic_description}</p>
                </div>
              </div>

              {cluster.relevant_keywords?.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {cluster.relevant_keywords.map((kw) => (
                    <span
                      key={kw}
                      className="rounded-md border border-[#0A3323]/10 bg-[#EFECC9] px-2 py-0.5 text-xs text-[#3B5748]"
                    >
                      {kw}
                    </span>
                  ))}
                </div>
              )}

              <div className="grid gap-4 md:grid-cols-2">
                <div>
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#5C7466]">
                    Linked Anonymized Tickets ({cluster.tickets?.length || 0})
                  </h3>
                  <ul className="max-h-44 space-y-1.5 overflow-y-auto text-xs">
                    {(cluster.tickets || []).map((t) => (
                      <li
                        key={t.id}
                        className="rounded-lg border border-[#0A3323]/10 bg-[#FFFDF7] p-2"
                      >
                        <span className="mr-2 font-mono text-[#5C7466]">
                          {stripDemoLabels(t.external_ticket_id)}
                        </span>
                        <span className="text-[#0A3323]">{t.subject_redacted}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div>
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#5C7466]">
                    Candidate KB Articles ({cluster.mappings?.length || 0})
                  </h3>
                  <ul className="space-y-1.5 text-xs">
                    {(cluster.mappings || []).map((m) => (
                      <li
                        key={m.id}
                        className="rounded-lg border border-[#0A3323]/12 bg-[#FFFDF7] p-2.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[#0A3323]">
                            {m.article_title || 'No candidate article matched'}
                          </span>
                          <StatusBadge label={m.coverage_status} variant="neutral" />
                        </div>
                        <div className="mt-1 text-[#5C7466]">
                          Relevance: {Math.round((m.similarity_score || 0) * 100)}% —{' '}
                          {m.explanation}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
