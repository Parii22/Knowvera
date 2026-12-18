import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiFetch } from '../api/client.js';
import { useWorkspace } from '../context/WorkspaceContext.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';
import { stripDemoLabels } from '../utils/displayText.js';

export function DashboardPage() {
  const { activeWorkspace } = useWorkspace();
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!activeWorkspace) return;
    setLoading(true);
    apiFetch('/analysis/dashboard')
      .then((dashData) => {
        setSummary(dashData);
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, [activeWorkspace]);

  const cov = summary?.coverageBreakdown || {};

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#0A3323]/12 pb-5">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="kv-page-title">
              {stripDemoLabels(activeWorkspace?.name) || 'Knowvera Dashboard'}
            </h1>
          </div>
          <p className="kv-page-subtitle">
            Knowvera Intelligence Overview — turn scattered knowledge into clear answers.
          </p>
        </div>

        <div className="flex flex-wrap gap-2.5">
          <Link to="/tickets" className="kv-btn-secondary px-3.5 py-2 text-sm">
            Import Tickets
          </Link>
          <Link to="/analysis-runs" className="kv-btn-primary px-4 py-2 text-sm">
            Analysis Runs
          </Link>
        </div>
      </div>

      {error && <div className="kv-alert-error px-4 py-3 text-sm">{error}</div>}

      {loading ? (
        <p className="text-sm text-[#5C7466]">Loading workspace intelligence summary...</p>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            <div className="kv-card p-5">
              <div className="text-xs font-semibold uppercase tracking-wide text-[#5C7466]">
                Support Tickets
              </div>
              <div className="mt-2 text-3xl font-semibold tracking-tight text-[#0A3323]">
                {summary?.ticketCount ?? 0}
              </div>
            </div>
            <div className="kv-card p-5">
              <div className="text-xs font-semibold uppercase tracking-wide text-[#5C7466]">
                KB Articles
              </div>
              <div className="mt-2 text-3xl font-semibold tracking-tight text-[#0A3323]">
                {summary?.articleCount ?? 0}
              </div>
            </div>
            <div className="kv-card p-5">
              <div className="text-xs font-semibold uppercase tracking-wide text-[#5C7466]">
                Topic Clusters
              </div>
              <div className="mt-2 text-3xl font-semibold tracking-tight text-[#0A3323]">
                {summary?.clusterCount ?? 0}
              </div>
            </div>
            <div className="kv-card border-[#D3968C]/50 bg-[#FCFBF2] p-5">
              <div className="text-xs font-semibold uppercase tracking-wide text-[#6B4411]">
                Pending Review
              </div>
              <div className="mt-2 text-3xl font-semibold tracking-tight text-[#7E2620]">
                {summary?.pendingReviewCount ?? 0}
              </div>
            </div>
            <div className="kv-card p-5">
              <div className="text-xs font-semibold uppercase tracking-wide text-[#5C7466]">
                Article Briefs
              </div>
              <div className="mt-2 text-3xl font-semibold tracking-tight text-[#0A3323]">
                {summary?.briefsCount ?? 0}
              </div>
            </div>
          </div>

          <div className="grid gap-6 lg:grid-cols-3">
            <div className="kv-card p-6 space-y-4">
              <h2 className="kv-section-title">Topic Coverage Breakdown</h2>
              {!summary?.latestRun ? (
                <p className="text-sm text-[#5C7466]">
                  No completed Knowvera analysis run yet. Import tickets and execute a run to see
                  documentation coverage.
                </p>
              ) : (
                <div className="space-y-3 text-sm">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-[#164A2C]">COVERED</span>
                    <span className="rounded-md bg-[#E5EFE0] px-2.5 py-0.5 font-semibold text-[#164A2C]">
                      {cov.COVERED || 0}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-[#6B4411]">PARTIALLY_COVERED</span>
                    <span className="rounded-md bg-[#F4E9CC] px-2.5 py-0.5 font-semibold text-[#6B4411]">
                      {cov.PARTIALLY_COVERED || 0}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-[#7E2620]">MISSING</span>
                    <span className="rounded-md bg-[#F6E2DF] px-2.5 py-0.5 font-semibold text-[#7E2620]">
                      {cov.MISSING || 0}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-[#0A3323]">NEEDS_REVIEW</span>
                    <span className="rounded-md bg-[#839958]/20 px-2.5 py-0.5 font-semibold text-[#0A3323]">
                      {cov.NEEDS_REVIEW || 0}
                    </span>
                  </div>
                  <div className="flex items-center justify-between border-t border-[#0A3323]/12 pt-3 text-xs text-[#3B5748]">
                    <span>Outdated / Contradiction Findings</span>
                    <span className="font-semibold text-[#0A3323]">
                      {summary.maintenanceCount}
                    </span>
                  </div>
                </div>
              )}
            </div>

            <div className="kv-card p-6 space-y-4 lg:col-span-2">
              <div className="flex items-center justify-between">
                <h2 className="kv-section-title">Top Priority Knowledge Gaps</h2>
                <Link
                  to="/gaps"
                  className="text-xs font-semibold text-[#0A3323] underline decoration-[#839958] underline-offset-4 hover:text-[#174B36]"
                >
                  View Full Gap Report
                </Link>
              </div>
              {!summary?.topGaps || summary.topGaps.length === 0 ? (
                <p className="text-sm text-[#5C7466]">
                  No prioritized gaps yet. Run the Knowvera analysis pipeline once datasets are
                  imported.
                </p>
              ) : (
                <ul className="divide-y divide-[#0A3323]/10 text-sm">
                  {summary.topGaps.map((g) => (
                    <li key={g.id} className="flex items-center justify-between gap-3 py-3">
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-[#0A3323]">
                          {g.topic_name || g.article_title || g.gap_type}
                        </div>
                        <div className="truncate text-xs text-[#5C7466]">{g.recommended_action}</div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <StatusBadge
                          label={g.coverage_status || g.maintenance_category}
                          variant={g.coverage_status === 'MISSING' ? 'danger' : 'warning'}
                        />
                        <span className="rounded-md bg-[#0A3323] px-2.5 py-0.5 text-xs font-semibold text-[#F7F4D5]">
                          {g.priority_score}
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
