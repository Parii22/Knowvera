import { useEffect, useState } from 'react';
import { apiFetch } from '../api/client.js';
import { useWorkspace } from '../context/WorkspaceContext.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';
import { stripDemoLabels } from '../utils/displayText.js';

const COVERAGE_BADGE = {
  COVERED: 'success',
  PARTIALLY_COVERED: 'warning',
  MISSING: 'danger',
  NEEDS_REVIEW: 'info',
};

const RELEVANCE_BADGE = {
  strong_candidate: { label: 'Strong Match', variant: 'success' },
  weak_candidate: { label: 'Partial Match', variant: 'warning' },
  no_relevant_candidate: { label: 'No Relevant Match', variant: 'danger' },
};

export function ArticleMappingDetailsPage() {
  const { activeWorkspace } = useWorkspace();
  const [mappings, setMappings] = useState([]);
  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!activeWorkspace) return;
    setLoading(true);
    apiFetch(
      `/analysis/mappings?coverageStatus=${encodeURIComponent(statusFilter)}`
    )
      .then((res) => setMappings(res.mappings || []))
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, [activeWorkspace, statusFilter]);

  const filtered = mappings.filter((m) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      m.topic_name?.toLowerCase().includes(q) ||
      m.article_title?.toLowerCase().includes(q) ||
      m.explanation?.toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#0A3323]/12 pb-5">
        <div>
          <h1 className="kv-page-title">Article Mapping Details</h1>
          <p className="kv-page-subtitle">
            Matched articles vs. actual content coverage assessment and supporting evidence.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search topic or article..."
            className="kv-input px-3 py-1.5 text-sm"
          />
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="kv-input px-3 py-1.5 text-sm"
          >
            <option value="">All Coverage Statuses</option>
            <option value="COVERED">COVERED</option>
            <option value="PARTIALLY_COVERED">PARTIALLY_COVERED</option>
            <option value="MISSING">MISSING</option>
            <option value="NEEDS_REVIEW">NEEDS_REVIEW</option>
          </select>
        </div>
      </div>

      {error && <div className="kv-alert-error px-4 py-3 text-sm">{error}</div>}

      {loading ? (
        <p className="text-sm text-[#5C7466]">Loading article mappings...</p>
      ) : filtered.length === 0 ? (
        <div className="kv-empty-state p-8 text-center text-sm">
          No article mappings available yet. Run a Knowvera analysis to evaluate KB coverage.
        </div>
      ) : (
        <div className="space-y-4">
          {filtered.map((m) => (
            <div key={m.id} className="kv-card p-6 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="kv-section-title">{m.topic_name}</h2>
                    <StatusBadge
                      label={m.coverage_status}
                      variant={COVERAGE_BADGE[m.coverage_status] || 'neutral'}
                    />
                    {m.relevance_tier && RELEVANCE_BADGE[m.relevance_tier] && (
                      <StatusBadge
                        label={RELEVANCE_BADGE[m.relevance_tier].label}
                        variant={RELEVANCE_BADGE[m.relevance_tier].variant}
                      />
                    )}
                    {m.is_primary && <StatusBadge label="Primary Match" variant="accent" />}
                  </div>
                  <div className="mt-1.5 text-xs text-[#5C7466]">
                    Matched Article:{' '}
                    <span className="font-semibold text-[#0A3323]">
                      {m.article_title
                        ? `${stripDemoLabels(m.external_article_id)} — ${m.article_title}`
                        : 'No matching KB article'}
                    </span>{' '}
                    · Relevance: {Math.round((m.similarity_score || 0) * 100)}% · Confidence:{' '}
                    {Math.round((m.model_confidence || 0) * 100)}%
                    {m.original_ai_status && m.original_ai_status !== m.coverage_status && (
                      <span className="ml-1 font-semibold text-[#0A3323]">
                        (Flagged for review)
                      </span>
                    )}
                  </div>
                </div>
                <span className="text-xs font-medium text-[#5C7466]">
                  {m.ticket_frequency} tickets
                </span>
              </div>

              <p className="text-sm text-[#3B5748]">{m.explanation}</p>

              {m.validation_reasons?.length > 0 && (
                <div className="kv-alert-info p-3.5">
                  <div className="mb-1 text-xs font-semibold text-[#0A3323]">Review Notes</div>
                  <ul className="list-disc pl-4 text-xs text-[#1E3E26] space-y-0.5">
                    {m.validation_reasons.map((r, idx) => (
                      <li key={idx}>{r}</li>
                    ))}
                  </ul>
                </div>
              )}

              {m.supporting_evidence?.length > 0 && (
                <div className="rounded-lg border border-[#0A3323]/12 bg-[#FFFDF7] p-3.5">
                  <div className="mb-1 text-xs font-semibold text-[#0A3323]">
                    Supporting Excerpts
                  </div>
                  <ul className="space-y-1 text-xs text-[#3B5748]">
                    {m.supporting_evidence.map((ev, i) => (
                      <li key={i}>
                        <span className="font-mono text-[#5C7466]">
                          [{stripDemoLabels(ev.article_id)}]
                        </span>{' '}
                        “{ev.excerpt}”
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {m.missing_information?.length > 0 && (
                <div className="kv-alert-warning p-3.5">
                  <div className="mb-1 text-xs font-semibold text-[#6B4411]">
                    Missing Information Identified
                  </div>
                  <ul className="list-disc pl-4 text-xs text-[#6B4411] space-y-0.5">
                    {m.missing_information.map((item, i) => (
                      <li key={i}>{item}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
