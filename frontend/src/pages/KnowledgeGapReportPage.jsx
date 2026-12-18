import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Download, FilePlus2 } from 'lucide-react';
import { apiFetch } from '../api/client.js';
import { useWorkspace } from '../context/WorkspaceContext.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';
import { stripDemoLabels } from '../utils/displayText.js';

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

const STATUS_VARIANT = {
  MISSING: 'danger',
  PARTIALLY_COVERED: 'warning',
  NEEDS_REVIEW: 'info',
  COVERED: 'success',
  approved: 'success',
  rejected: 'danger',
  pending: 'neutral',
  reclassified: 'info',
};

export function KnowledgeGapReportPage() {
  const { activeWorkspace } = useWorkspace();
  const navigate = useNavigate();

  const [gaps, setGaps] = useState([]);
  const [gapType, setGapType] = useState('');
  const [coverageStatus, setCoverageStatus] = useState('');
  const [search, setSearch] = useState('');
  const [expandedEvidenceId, setExpandedEvidenceId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [generatingId, setGeneratingId] = useState(null);
  const [error, setError] = useState(null);

  const loadGaps = useCallback(async () => {
    if (!activeWorkspace) return;
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        gapType,
        coverageStatus,
        search,
      }).toString();
      const res = await apiFetch(`/analysis/gaps?${qs}`);
      setGaps(res.gaps || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [activeWorkspace, gapType, coverageStatus, search]);

  useEffect(() => {
    loadGaps();
  }, [loadGaps]);

  async function handleExport(format) {
    try {
      const res = await apiFetch(`/analysis/gaps/export?format=${format}`, { rawResponse: true });
      const blob = await res.blob();
      const ext = format === 'markdown' ? 'md' : format;
      downloadBlob(blob, `knowledge_gap_report.${ext}`);
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleGenerateBrief(gapId) {
    setError(null);
    setGeneratingId(gapId);
    try {
      const res = await apiFetch('/briefs/generate', {
        method: 'POST',
        body: JSON.stringify({ knowledgeGapId: gapId }),
      });
      navigate(`/briefs?selected=${res.brief.id}`);
    } catch (err) {
      setError(err.message);
    } finally {
      setGeneratingId(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#0A3323]/12 pb-5">
        <div>
          <h1 className="kv-page-title">Knowledge Gap Report</h1>
          <p className="kv-page-subtitle">
            Prioritized content gaps and documentation audit findings scored by Frequency, Severity,
            and Recency.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => handleExport('csv')}
            className="kv-btn-secondary px-3 py-1.5 text-xs"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={() => handleExport('markdown')}
            className="kv-btn-secondary px-3 py-1.5 text-xs"
          >
            <Download className="h-3.5 w-3.5" />
            Export Markdown
          </button>
          <button
            type="button"
            onClick={() => handleExport('json')}
            className="kv-btn-secondary px-3 py-1.5 text-xs"
          >
            <Download className="h-3.5 w-3.5" />
            Export JSON
          </button>
        </div>
      </div>

      {error && <div className="kv-alert-error px-4 py-3 text-sm">{error}</div>}

      <div className="flex flex-wrap gap-3">
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search topic, article, or action..."
          className="kv-input w-64 px-3 py-1.5 text-sm"
        />
        <select
          value={gapType}
          onChange={(e) => setGapType(e.target.value)}
          className="kv-input px-3 py-1.5 text-sm"
        >
          <option value="">All Gap Types</option>
          <option value="coverage_gap">Coverage Gap</option>
          <option value="outdated_article">Outdated Article</option>
          <option value="contradiction">Contradiction</option>
          <option value="overlap">Overlap</option>
        </select>
        <select
          value={coverageStatus}
          onChange={(e) => setCoverageStatus(e.target.value)}
          className="kv-input px-3 py-1.5 text-sm"
        >
          <option value="">All Coverage Statuses</option>
          <option value="MISSING">MISSING</option>
          <option value="PARTIALLY_COVERED">PARTIALLY_COVERED</option>
          <option value="NEEDS_REVIEW">NEEDS_REVIEW</option>
        </select>
      </div>

      {loading ? (
        <p className="text-sm text-[#5C7466]">Loading ranked knowledge gaps...</p>
      ) : gaps.length === 0 ? (
        <div className="kv-empty-state p-8 text-center text-sm">
          No knowledge gaps match your filter. Run Knowvera analysis to generate prioritized gaps.
        </div>
      ) : (
        <div className="space-y-4">
          {gaps.map((g, idx) => (
            <div key={g.id} className="kv-card p-5 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-semibold text-[#5C7466]">
                      #{idx + 1}
                    </span>
                    <h2 className="kv-section-title">
                      {g.topic_name || g.article_title || g.gap_type}
                    </h2>
                    <StatusBadge
                      label={
                        g.human_classification || g.coverage_status || g.maintenance_category
                      }
                      variant={
                        STATUS_VARIANT[g.human_classification || g.coverage_status] || 'warning'
                      }
                    />
                    <StatusBadge
                      label={`Review: ${g.review_status}`}
                      variant={STATUS_VARIANT[g.review_status] || 'neutral'}
                    />
                  </div>
                  <div className="mt-1 text-xs text-[#5C7466]">
                    Frequency: {g.ticket_frequency || 0} tickets · Matched Article:{' '}
                    {g.article_title || 'None'}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="rounded-lg bg-[#0A3323] px-3 py-1.5 text-center text-[#F7F4D5]">
                    <div className="text-[10px] uppercase tracking-wide text-[#F7F4D5]/70">
                      Priority
                    </div>
                    <div className="text-sm font-bold">{g.priority_score}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedEvidenceId((prev) => (prev === g.id ? null : g.id))
                    }
                    className="kv-btn-secondary px-3 py-2 text-xs"
                  >
                    {expandedEvidenceId === g.id ? 'Hide Evidence' : 'Inspect Evidence'}
                  </button>
                  <Link
                    to={`/review-queue?gapId=${g.id}`}
                    className="kv-btn-secondary px-3 py-2 text-xs"
                  >
                    Review
                  </Link>
                  <button
                    type="button"
                    disabled={generatingId === g.id}
                    onClick={() => handleGenerateBrief(g.id)}
                    className="kv-btn-primary px-3 py-2 text-xs"
                  >
                    <FilePlus2 className="h-3.5 w-3.5" />
                    {generatingId === g.id ? 'Generating...' : 'Generate Brief'}
                  </button>
                </div>
              </div>

              <div className="kv-card-subtle grid gap-3 p-3 text-xs text-[#3B5748] sm:grid-cols-3">
                <div>
                  Frequency Score: <span className="font-semibold text-[#0A3323]">{g.frequency_score}</span>
                </div>
                <div>
                  Severity Score: <span className="font-semibold text-[#0A3323]">{g.severity_score}</span>
                </div>
                <div>
                  Recency Score: <span className="font-semibold text-[#0A3323]">{g.recency_score}</span>
                </div>
              </div>

              <p className="text-xs text-[#3B5748]">{g.priority_reason}</p>
              <div className="text-sm text-[#0A3323]">
                <span className="font-semibold">Recommended Action: </span>
                {g.recommended_action}
              </div>

              {expandedEvidenceId === g.id && (
                <div className="rounded-lg border border-[#0A3323]/14 bg-[#FFFDF7] p-3.5 text-xs space-y-2">
                  {g.evidence?.explanation && (
                    <div>
                      <span className="font-semibold text-[#0A3323]">AI Explanation: </span>
                      <span className="text-[#3B5748]">{g.evidence.explanation}</span>
                    </div>
                  )}
                  {g.representative_questions?.length > 0 && (
                    <div>
                      <div className="font-semibold text-[#0A3323]">Representative Tickets:</div>
                      <ul className="list-disc pl-4 text-[#3B5748]">
                        {g.representative_questions.map((q, i) => (
                          <li key={i}>{q}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {g.evidence?.missing_information?.length > 0 && (
                    <div>
                      <div className="font-semibold text-[#6B4411]">Missing Information:</div>
                      <ul className="list-disc pl-4 text-[#6B4411]">
                        {g.evidence.missing_information.map((m, i) => (
                          <li key={i}>{m}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {(g.evidence?.supporting_evidence || g.evidence?.conflicting_passages)?.length >
                    0 && (
                    <div>
                      <div className="font-semibold text-[#0A3323]">Article Excerpts:</div>
                      <ul className="space-y-1 text-[#3B5748]">
                        {(g.evidence.supporting_evidence || g.evidence.conflicting_passages).map(
                          (ev, i) => (
                            <li key={i}>
                              <span className="font-mono text-[#5C7466]">
                                [{stripDemoLabels(ev.article_id)}]
                              </span>{' '}
                              “{ev.excerpt}”
                            </li>
                          )
                        )}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
