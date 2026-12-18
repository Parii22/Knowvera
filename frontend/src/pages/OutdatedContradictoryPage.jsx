import { useEffect, useState } from 'react';
import { apiFetch } from '../api/client.js';
import { useWorkspace } from '../context/WorkspaceContext.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';
import { stripDemoLabels } from '../utils/displayText.js';

const CATEGORY_LABELS = {
  age_based_suggestion: { label: 'Age-Based Suggestion', variant: 'neutral' },
  potential_inconsistency: { label: 'Potential Inconsistency', variant: 'warning' },
  evidence_backed_contradiction: { label: 'Evidence-Backed Contradiction', variant: 'danger' },
  confirmed_outdated: { label: 'Potentially Outdated Content', variant: 'warning' },
  duplicate_overlap: { label: 'Duplicate / Overlap', variant: 'info' },
};

export function OutdatedContradictoryPage() {
  const { activeWorkspace } = useWorkspace();
  const [findings, setFindings] = useState([]);
  const [categoryFilter, setCategoryFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!activeWorkspace) return;
    setLoading(true);
    apiFetch(`/analysis/maintenance?category=${encodeURIComponent(categoryFilter)}`)
      .then((res) => setFindings(res.findings || []))
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, [activeWorkspace, categoryFilter]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#0A3323]/12 pb-5">
        <div>
          <h1 className="kv-page-title">Outdated & Contradictory Articles</h1>
          <p className="kv-page-subtitle">
            Knowvera maintenance audit distinguishing age-based review suggestions from
            evidence-backed contradictions. Articles are never auto-deleted or auto-edited.
          </p>
        </div>

        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className="kv-input px-3 py-1.5 text-sm"
        >
          <option value="">All Finding Categories</option>
          <option value="evidence_backed_contradiction">Evidence-Backed Contradiction</option>
          <option value="confirmed_outdated">Outdated Content (Human Review)</option>
          <option value="age_based_suggestion">Age-Based Suggestion</option>
          <option value="potential_inconsistency">Potential Inconsistency</option>
          <option value="duplicate_overlap">Duplicate / Overlap</option>
        </select>
      </div>

      {error && <div className="kv-alert-error px-4 py-3 text-sm">{error}</div>}

      {loading ? (
        <p className="text-sm text-[#5C7466]">Loading maintenance findings...</p>
      ) : findings.length === 0 ? (
        <div className="kv-empty-state p-8 text-center text-sm">
          No outdated or contradictory article findings for this filter.
        </div>
      ) : (
        <div className="space-y-4">
          {findings.map((f) => {
            const meta = CATEGORY_LABELS[f.maintenance_category] || {
              label: f.maintenance_category,
              variant: 'neutral',
            };
            const passages = f.evidence?.conflicting_passages || [];
            return (
              <div
                key={f.id}
                className={`kv-card p-6 space-y-3 ${
                  f.is_contradiction ? 'border-[#7E2620]/30' : ''
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge label={meta.label} variant={meta.variant} />
                    {f.is_contradiction && (
                      <StatusBadge label="Policy Conflict (High Risk)" variant="danger" />
                    )}
                    <span className="text-sm font-semibold text-[#0A3323]">
                      {f.conflicting_articles?.length > 1
                        ? f.conflicting_articles
                            .map((a) => `${a.title} (${stripDemoLabels(a.external_article_id)})`)
                            .join(' vs. ')
                        : f.article_title || stripDemoLabels(f.external_article_id)}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusBadge label={`Priority: ${f.priority_score}/100`} variant="info" />
                    <StatusBadge label={`Review: ${f.review_status}`} variant="neutral" />
                  </div>
                </div>

                <p className="text-sm text-[#3B5748]">{f.priority_reason}</p>

                <div className="text-xs text-[#3B5748]">
                  <span className="font-semibold text-[#0A3323]">Recommended Action: </span>
                  {f.recommended_action}
                </div>

                {passages.length > 0 && (
                  <div className="rounded-lg border border-[#0A3323]/12 bg-[#FFFDF7] p-3.5">
                    <div className="mb-1 text-xs font-semibold text-[#0A3323]">
                      Evidence Passages
                    </div>
                    <ul className="space-y-1.5 text-xs text-[#3B5748]">
                      {passages.map((p, idx) => (
                        <li key={idx}>
                          <span className="font-mono font-semibold text-[#5C7466]">
                            [{stripDemoLabels(p.article_id)}]
                          </span>{' '}
                          “{p.excerpt}”
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
