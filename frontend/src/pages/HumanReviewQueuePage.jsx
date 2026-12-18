import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CheckCircle2, MessageSquare, RefreshCw, XCircle } from 'lucide-react';
import { apiFetch } from '../api/client.js';
import { useWorkspace } from '../context/WorkspaceContext.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';
import { stripDemoLabels } from '../utils/displayText.js';

const REVIEW_BADGE = {
  pending: 'warning',
  approved: 'success',
  rejected: 'danger',
  reclassified: 'info',
};

export function HumanReviewQueuePage() {
  const { activeWorkspace } = useWorkspace();
  const [searchParams] = useSearchParams();
  const initialGapId = searchParams.get('gapId');
  const [gaps, setGaps] = useState([]);
  const [statusFilter, setStatusFilter] = useState('');
  const [selectedDetail, setSelectedDetail] = useState(null);
  const [comments, setComments] = useState('');
  const [reclassValue, setReclassValue] = useState('PARTIALLY_COVERED');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const [message, setMessage] = useState(null);

  const loadQueue = useCallback(async () => {
    if (!activeWorkspace) return;
    setLoading(true);
    try {
      const res = await apiFetch(`/analysis/gaps?reviewStatus=${encodeURIComponent(statusFilter)}`);
      const list = res.gaps || [];
      setGaps(list);
      if (list.length > 0) {
        const preferred = initialGapId && list.some((g) => g.id === initialGapId)
          ? initialGapId
          : null;
        const targetId =
          preferred ||
          (selectedDetail?.id && list.some((g) => g.id === selectedDetail.id)
            ? selectedDetail.id
            : list[0].id);
        const detail = await apiFetch(`/reviews/gaps/${targetId}`);
        setSelectedDetail(detail.gap);
      } else {
        setSelectedDetail(null);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [activeWorkspace, statusFilter]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    loadQueue();
  }, [loadQueue]);

  async function selectGap(gapId) {
    setError(null);
    setMessage(null);
    try {
      const detail = await apiFetch(`/reviews/gaps/${gapId}`);
      setSelectedDetail(detail.gap);
    } catch (err) {
      setError(err.message);
    }
  }

  async function submitDecision(decision) {
    if (!selectedDetail) return;
    setSubmitting(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiFetch(`/reviews/gaps/${selectedDetail.id}/decisions`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          updatedClassification: decision === 'reclassified' ? reclassValue : null,
          comments,
        }),
      });
      setSelectedDetail(res.gap);
      setComments('');
      setMessage(`Recorded human decision: ${decision}.`);
      const listRes = await apiFetch(
        `/analysis/gaps?reviewStatus=${encodeURIComponent(statusFilter)}`
      );
      setGaps(listRes.gaps || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  const canReview = ['owner', 'admin', 'reviewer'].includes(activeWorkspace?.role);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#0A3323]/12 pb-5">
        <div>
          <h1 className="kv-page-title">Human Review Queue</h1>
          <p className="kv-page-subtitle">
            Inspect Knowvera findings, anonymized ticket examples, relevance scores, and article
            evidence. Human reviewers retain final authority.
          </p>
        </div>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="kv-input px-3 py-1.5 text-sm"
        >
          <option value="">All Review Statuses</option>
          <option value="pending">Pending</option>
          <option value="approved">Approved</option>
          <option value="reclassified">Reclassified</option>
          <option value="rejected">Rejected</option>
        </select>
      </div>

      {error && <div className="kv-alert-error px-4 py-3 text-sm">{error}</div>}
      {message && <div className="kv-alert-success px-4 py-3 text-sm">{message}</div>}

      {loading ? (
        <p className="text-sm text-[#5C7466]">Loading review queue...</p>
      ) : gaps.length === 0 ? (
        <div className="kv-empty-state p-8 text-center text-sm">
          No items in this review filter.
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-3">
          <div className="kv-card p-4 space-y-2 max-h-[75vh] overflow-y-auto">
            <h2 className="text-sm font-semibold text-[#0A3323]">Findings ({gaps.length})</h2>
            {gaps.map((g) => (
              <button
                key={g.id}
                type="button"
                onClick={() => selectGap(g.id)}
                className={`w-full rounded-xl border p-3 text-left text-xs transition-colors ${
                  selectedDetail?.id === g.id
                    ? 'border-[#839958] bg-[#839958]/12'
                    : 'border-[#0A3323]/12 bg-[#FFFDF7] hover:bg-[#EFECC9]/45'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <StatusBadge
                    label={g.review_status}
                    variant={REVIEW_BADGE[g.review_status] || 'neutral'}
                  />
                  <span className="font-semibold text-[#0A3323]">P{g.priority_score}</span>
                </div>
                <div className="mt-1.5 font-semibold text-[#0A3323]">
                  {g.topic_name || g.article_title || g.gap_type}
                </div>
                <div className="mt-0.5 text-[11px] text-[#5C7466]">
                  AI: {g.coverage_status || g.maintenance_category}
                  {g.human_classification ? ` · Human: ${g.human_classification}` : ''}
                </div>
              </button>
            ))}
          </div>

          {selectedDetail && (
            <div className="kv-card p-6 space-y-5 lg:col-span-2">
              <div className="border-b border-[#0A3323]/12 pb-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-lg font-semibold text-[#0A3323]">
                    {selectedDetail.topic_name || selectedDetail.article_title}
                  </h2>
                  <StatusBadge
                    label={`Human Review: ${selectedDetail.review_status}`}
                    variant={REVIEW_BADGE[selectedDetail.review_status] || 'neutral'}
                  />
                </div>
                <div className="mt-2 flex flex-wrap gap-3 text-xs text-[#3B5748]">
                  <span>
                    <strong>AI Classification:</strong>{' '}
                    {selectedDetail.coverage_status || selectedDetail.maintenance_category}
                  </span>
                  {selectedDetail.human_classification && (
                    <span className="font-semibold text-[#0A3323]">
                      <strong>Human Override:</strong> {selectedDetail.human_classification}
                    </span>
                  )}
                  <span>
                    <strong>Priority Score:</strong> {selectedDetail.priority_score}/100
                  </span>
                </div>
                <p className="mt-2 text-xs text-[#5C7466]">{selectedDetail.priority_reason}</p>
              </div>

              {selectedDetail.tickets?.length > 0 && (
                <div>
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#5C7466]">
                    Anonymized Ticket Examples ({selectedDetail.tickets.length})
                  </h3>
                  <ul className="max-h-36 space-y-1.5 overflow-y-auto text-xs">
                    {selectedDetail.tickets.map((t) => (
                      <li
                        key={t.id}
                        className="rounded-lg border border-[#0A3323]/10 bg-[#FFFDF7] px-3 py-2"
                      >
                        <span className="mr-2 font-mono text-[#5C7466]">
                          {stripDemoLabels(t.external_ticket_id)}
                        </span>
                        <span className="text-[#0A3323]">{t.subject_redacted}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {selectedDetail.mappings?.length > 0 && (
                <div>
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#5C7466]">
                    Matched KB Articles & AI Explanations
                  </h3>
                  <ul className="space-y-2 text-xs">
                    {selectedDetail.mappings.map((m) => (
                      <li
                        key={m.id}
                        className="rounded-lg border border-[#0A3323]/12 bg-[#FFFDF7] p-3"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-[#0A3323]">
                            {m.article_title || 'No article matched'}
                          </span>
                          <span className="text-[#5C7466]">
                            Relevance: {Math.round((m.similarity_score || 0) * 100)}%
                          </span>
                        </div>
                        <p className="mt-1 text-[#3B5748]">{m.explanation}</p>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {selectedDetail.briefs?.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-semibold text-[#0A3323]">Linked Briefs:</span>
                  {selectedDetail.briefs.map((b) => (
                    <Link
                      key={b.id}
                      to={`/briefs?selected=${b.id}`}
                      className="rounded-md border border-[#839958]/45 bg-[#839958]/15 px-2.5 py-1 font-medium text-[#0A3323] hover:underline"
                    >
                      {b.title} ({b.status})
                    </Link>
                  ))}
                </div>
              )}

              {canReview && (
                <div className="kv-card-subtle p-4 space-y-3">
                  <h3 className="text-sm font-semibold text-[#0A3323]">Record Review Decision</h3>
                  <textarea
                    rows={2}
                    value={comments}
                    onChange={(e) => setComments(e.target.value)}
                    placeholder="Add reviewer comments or rationale..."
                    className="kv-input w-full px-3 py-2 text-xs"
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => submitDecision('approved')}
                      className="kv-btn-primary px-3 py-1.5 text-xs"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Approve Gap
                    </button>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => submitDecision('rejected')}
                      className="kv-btn-danger px-3 py-1.5 text-xs"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      Reject
                    </button>
                    <select
                      value={reclassValue}
                      onChange={(e) => setReclassValue(e.target.value)}
                      className="kv-input px-2.5 py-1.5 text-xs"
                    >
                      <option value="COVERED">COVERED</option>
                      <option value="PARTIALLY_COVERED">PARTIALLY_COVERED</option>
                      <option value="MISSING">MISSING</option>
                      <option value="NEEDS_REVIEW">NEEDS_REVIEW</option>
                      <option value="confirmed_outdated">confirmed_outdated</option>
                      <option value="evidence_backed_contradiction">
                        evidence_backed_contradiction
                      </option>
                    </select>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => submitDecision('reclassified')}
                      className="kv-btn-moss px-3 py-1.5 text-xs"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      Reclassify
                    </button>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => submitDecision('comment')}
                      className="kv-btn-secondary px-3 py-1.5 text-xs"
                    >
                      <MessageSquare className="h-3.5 w-3.5" />
                      Comment Only
                    </button>
                  </div>
                </div>
              )}

              <div>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#5C7466]">
                  Review Audit Trail ({selectedDetail.decisions?.length || 0})
                </h3>
                {(!selectedDetail.decisions || selectedDetail.decisions.length === 0) ? (
                  <p className="text-xs text-[#5C7466]">No human review decisions recorded yet.</p>
                ) : (
                  <ul className="space-y-1.5 text-xs">
                    {selectedDetail.decisions.map((d) => (
                      <li
                        key={d.id}
                        className="rounded-lg border border-[#0A3323]/12 bg-[#FFFDF7] p-2.5"
                      >
                        <div className="flex justify-between">
                          <span className="font-semibold text-[#0A3323]">
                            {d.reviewer_email} — {d.decision}
                            {d.decision === 'reclassified'
                              ? ` (${d.previous_classification} → ${d.updated_classification})`
                              : ''}
                          </span>
                          <span className="text-[#5C7466]">{d.created_at?.slice(0, 19)}</span>
                        </div>
                        {d.comments && <p className="mt-1 text-[#3B5748]">{d.comments}</p>}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
