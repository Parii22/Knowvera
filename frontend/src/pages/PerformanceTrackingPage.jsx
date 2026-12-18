import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, TrendingDown } from 'lucide-react';
import { apiFetch } from '../api/client.js';
import { useWorkspace } from '../context/WorkspaceContext.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';

export function PerformanceTrackingPage() {
  const { activeWorkspace } = useWorkspace();
  const [publications, setPublications] = useState([]);
  const [metrics, setMetrics] = useState([]);
  const [windowDays, setWindowDays] = useState(30);
  const [computing, setComputing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const loadData = useCallback(async () => {
    if (!activeWorkspace) return;
    setLoading(true);
    try {
      const [pubRes, metRes] = await Promise.all([
        apiFetch('/reviews/publications'),
        apiFetch('/metrics'),
      ]);
      setPublications(pubRes.publications || []);
      setMetrics(metRes.metrics || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [activeWorkspace]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  async function handleCompute() {
    setError(null);
    setComputing(true);
    try {
      const res = await apiFetch('/metrics/compute', {
        method: 'POST',
        body: JSON.stringify({ windowDays: Number(windowDays) }),
      });
      setMetrics(res.metrics || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setComputing(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#0A3323]/12 pb-5">
        <div>
          <h1 className="kv-page-title">Performance & Repeat-Ticket Tracking</h1>
          <p className="kv-page-subtitle">
            Compare topic-matched ticket volume over comparable windows before and after article
            publication.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <select
            value={windowDays}
            onChange={(e) => setWindowDays(Number(e.target.value))}
            className="kv-input px-3 py-1.5 text-sm"
          >
            <option value={7}>7-day window</option>
            <option value={14}>14-day window</option>
            <option value={30}>30-day window</option>
            <option value={60}>60-day window</option>
          </select>
          <button
            type="button"
            disabled={computing}
            onClick={handleCompute}
            className="kv-btn-primary px-3.5 py-2 text-sm"
          >
            <RefreshCw className="h-4 w-4" />
            {computing ? 'Measuring...' : 'Measure Before / After'}
          </button>
        </div>
      </div>

      <div className="kv-alert-info px-4 py-3 text-xs">
        Methodology Note: Reduction (%) = ((Before − After) / Before) × 100 over equal time
        windows. Observed declines indicate correlation with publication timing, not proven
        causation.
      </div>

      {error && <div className="kv-alert-error px-4 py-3 text-sm">{error}</div>}

      {loading ? (
        <p className="text-sm text-[#5C7466]">Loading publication metrics...</p>
      ) : publications.length === 0 ? (
        <div className="kv-empty-state p-8 text-center text-sm">
          No published articles recorded yet. Approve an article brief and record its publication to
          track repeat-ticket trends.
        </div>
      ) : (
        <>
          <div className="kv-card p-6 space-y-3">
            <h2 className="kv-section-title">Published Articles ({publications.length})</h2>
            <ul className="divide-y divide-[#0A3323]/10 text-sm">
              {publications.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <div>
                    <div className="font-semibold text-[#0A3323]">{p.title}</div>
                    <div className="text-xs text-[#5C7466]">
                      Topic: {p.topic_name || 'Unlinked'} · Published:{' '}
                      {p.published_at?.slice(0, 10)}
                    </div>
                  </div>
                  <span className="text-xs text-[#5C7466]">{p.published_by_email}</span>
                </li>
              ))}
            </ul>
          </div>

          {metrics.length === 0 ? (
            <div className="kv-card p-6 text-sm text-[#3B5748]">
              Click “Measure Before / After” above to compute repeat-ticket comparisons across
              imported datasets.
            </div>
          ) : (
            <div className="space-y-4">
              {metrics.map((m) => (
                <div key={m.id} className="kv-card p-6 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <TrendingDown className="h-4 w-4 text-[#839958]" />
                        <h3 className="kv-section-title">{m.publication_title}</h3>
                        <StatusBadge
                          label={
                            m.is_complete_window ? 'Complete Window' : 'Incomplete Window'
                          }
                          variant={m.is_complete_window ? 'success' : 'warning'}
                        />
                      </div>
                      <div className="mt-1 text-xs text-[#5C7466]">
                        Topic: {m.topic_name || 'N/A'} · Window: ±{m.window_days} days around{' '}
                        {m.published_at?.slice(0, 10)} · Sample Size: {m.sample_size} tickets
                      </div>
                    </div>

                    <div className="text-right">
                      <div className="text-xs text-[#5C7466]">Observed Reduction</div>
                      <div className="text-xl font-bold text-[#0A3323]">
                        {m.reduction_percent === null ? 'N/A (0 baseline)' : `${m.reduction_percent}%`}
                      </div>
                    </div>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-4 text-xs">
                    <div className="kv-card-subtle p-3.5">
                      <div className="text-[#5C7466]">Before Volume</div>
                      <div className="mt-0.5 text-lg font-semibold text-[#0A3323]">
                        {m.before_count}
                      </div>
                      <div className="text-[11px] text-[#5C7466]">
                        {m.before_start?.slice(0, 10)} → {m.before_end?.slice(0, 10)}
                      </div>
                    </div>
                    <div className="kv-card-subtle p-3.5">
                      <div className="text-[#5C7466]">After Volume</div>
                      <div className="mt-0.5 text-lg font-semibold text-[#0A3323]">
                        {m.after_count}
                      </div>
                      <div className="text-[11px] text-[#5C7466]">
                        {m.after_start?.slice(0, 10)} → {m.after_end?.slice(0, 10)}
                      </div>
                    </div>
                    <div className="kv-card-subtle p-3.5">
                      <div className="text-[#5C7466]">Absolute Change</div>
                      <div className="mt-0.5 text-lg font-semibold text-[#0A3323]">
                        {m.absolute_change > 0 ? `+${m.absolute_change}` : m.absolute_change}
                      </div>
                    </div>
                    <div className="kv-card-subtle p-3.5">
                      <div className="text-[#5C7466]">Total Sample Size</div>
                      <div className="mt-0.5 text-lg font-semibold text-[#0A3323]">
                        {m.sample_size}
                      </div>
                    </div>
                  </div>

                  {Array.isArray(m.trend) && m.trend.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-xs font-semibold text-[#3B5748]">
                        Daily Matched Ticket Trend
                      </div>
                      <div className="flex items-end gap-1.5 h-20 rounded-lg border border-[#0A3323]/12 bg-[#EFECC9]/55 p-2 overflow-x-auto">
                        {m.trend.map((pt) => {
                          const max = Math.max(1, ...m.trend.map((x) => x.count));
                          const heightPct = Math.max(12, Math.round((pt.count / max) * 100));
                          return (
                            <div
                              key={pt.date}
                              className="flex flex-col items-center justify-end h-full min-w-[28px]"
                              title={`${pt.date}: ${pt.count} ticket(s)`}
                            >
                              <div
                                style={{ height: `${heightPct}%` }}
                                className="w-4 rounded-t bg-[#0A3323] transition-colors hover:bg-[#839958]"
                              />
                              <span className="mt-1 text-[9px] text-[#5C7466]">
                                {pt.date.slice(5)}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <p className="text-xs text-[#5C7466] italic">{m.caveat_note}</p>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
