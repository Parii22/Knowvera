import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Check, Download, Save, X } from 'lucide-react';
import { apiFetch } from '../api/client.js';
import { useWorkspace } from '../context/WorkspaceContext.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

const STATUS_VARIANT = {
  draft: 'neutral',
  approved: 'success',
  rejected: 'danger',
  published: 'info',
};

export function ArticleBriefEditorPage() {
  const { activeWorkspace } = useWorkspace();
  const [searchParams] = useSearchParams();
  const initialSelected = searchParams.get('selected');

  const [briefs, setBriefs] = useState([]);
  const [selected, setSelected] = useState(null);
  const [form, setForm] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [showPublishBox, setShowPublishBox] = useState(false);
  const [publishDate, setPublishDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [publishNotes, setPublishNotes] = useState('');
  const [error, setError] = useState(null);
  const [message, setMessage] = useState(null);

  const loadBriefs = useCallback(async () => {
    if (!activeWorkspace) return;
    setLoading(true);
    try {
      const res = await apiFetch('/briefs');
      const list = res.briefs || [];
      setBriefs(list);
      const target =
        list.find((b) => b.id === (initialSelected || selected?.id)) || list[0] || null;
      setSelected(target);
      if (target) {
        setForm({
          title: target.title,
          problem_statement: target.problem_statement,
          target_intent: target.target_intent,
          content_owner: target.content_owner || 'NEEDS_HUMAN_INPUT',
          headingsText: (target.headings || []).join('\n'),
          missingText: (target.missing_information || []).join('\n'),
        });
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [activeWorkspace, initialSelected]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    loadBriefs();
  }, [loadBriefs]);

  function selectBrief(b) {
    setSelected(b);
    setMessage(null);
    setError(null);
    setForm({
      title: b.title,
      problem_statement: b.problem_statement,
      target_intent: b.target_intent,
      content_owner: b.content_owner || 'NEEDS_HUMAN_INPUT',
      headingsText: (b.headings || []).join('\n'),
      missingText: (b.missing_information || []).join('\n'),
    });
  }

  async function handleSave(e) {
    e.preventDefault();
    if (!selected || !form) return;
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const headings = form.headingsText
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
      const missing_information = form.missingText
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);

      const res = await apiFetch(`/briefs/${selected.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          title: form.title,
          problem_statement: form.problem_statement,
          target_intent: form.target_intent,
          content_owner: form.content_owner,
          headings,
          missing_information,
        }),
      });
      setSelected(res.brief);
      setBriefs((prev) => prev.map((b) => (b.id === res.brief.id ? res.brief : b)));
      setMessage('Brief draft saved.');
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function handleDecide(decision) {
    if (!selected) return;
    setError(null);
    setMessage(null);
    try {
      const res = await apiFetch(`/briefs/${selected.id}/decide`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      setSelected(res.brief);
      setBriefs((prev) => prev.map((b) => (b.id === res.brief.id ? res.brief : b)));
      setMessage(`Brief marked as ${decision}.`);
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleExportMd() {
    if (!selected) return;
    try {
      const res = await apiFetch(`/briefs/${selected.id}/export.md`, { rawResponse: true });
      downloadBlob(await res.blob(), `brief_${selected.id}.md`);
    } catch (err) {
      setError(err.message);
    }
  }

  async function handlePublishBrief(e) {
    if (e) e.preventDefault();
    if (!selected) return;
    setError(null);
    setMessage(null);
    try {
      const isoPublishedAt = publishDate
        ? new Date(`${publishDate}T00:00:00Z`).toISOString()
        : new Date().toISOString();
      await apiFetch('/reviews/publications', {
        method: 'POST',
        body: JSON.stringify({
          briefId: selected.id,
          title: selected.title,
          publishedAt: isoPublishedAt,
          notes: publishNotes || 'Published from Article Brief Editor',
        }),
      });
      setShowPublishBox(false);
      setPublishNotes('');
      await loadBriefs();
      setMessage('Article recorded as published and linked for repeat-ticket tracking.');
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="space-y-6">
      <div className="border-b border-[#0A3323]/12 pb-5">
        <h1 className="kv-page-title">Article Brief Editor</h1>
        <p className="kv-page-subtitle">
          Review, edit, approve, and export grounded Knowvera article briefs. Missing company
          policies are marked NEEDS_HUMAN_INPUT and remain drafts until human approval.
        </p>
      </div>

      {error && <div className="kv-alert-error px-4 py-3 text-sm">{error}</div>}
      {message && <div className="kv-alert-success px-4 py-3 text-sm">{message}</div>}

      {loading ? (
        <p className="text-sm text-[#5C7466]">Loading briefs...</p>
      ) : briefs.length === 0 ? (
        <div className="kv-empty-state p-8 text-center text-sm">
          No article briefs generated yet. Generate a brief from the Knowledge Gap Report.
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-3">
          <div className="kv-card p-4 space-y-2">
            <h2 className="text-sm font-semibold text-[#0A3323]">Briefs ({briefs.length})</h2>
            <ul className="space-y-2">
              {briefs.map((b) => (
                <li key={b.id}>
                  <button
                    type="button"
                    onClick={() => selectBrief(b)}
                    className={`w-full rounded-xl border p-3 text-left text-xs transition-colors ${
                      selected?.id === b.id
                        ? 'border-[#839958] bg-[#839958]/12'
                        : 'border-[#0A3323]/12 bg-[#FFFDF7] hover:bg-[#EFECC9]/45'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <StatusBadge label={b.status} variant={STATUS_VARIANT[b.status] || 'neutral'} />
                      <span className="text-[11px] text-[#5C7466]">{b.brief_type}</span>
                    </div>
                    <div className="mt-1.5 font-semibold text-[#0A3323]">{b.title}</div>
                  </button>
                </li>
              ))}
            </ul>
          </div>

          {selected && form && (
            <form onSubmit={handleSave} className="kv-card p-6 space-y-4 lg:col-span-2">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#0A3323]/12 pb-3">
                <div className="flex items-center gap-2">
                  <StatusBadge
                    label={selected.status}
                    variant={STATUS_VARIANT[selected.status] || 'neutral'}
                  />
                  <StatusBadge label={selected.brief_type} variant="info" />
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={handleExportMd}
                    className="kv-btn-secondary px-2.5 py-1.5 text-xs"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Export .md
                  </button>
                  {['owner', 'admin', 'reviewer'].includes(activeWorkspace?.role) && (
                    <>
                      <button
                        type="button"
                        onClick={() => handleDecide('approved')}
                        className="kv-btn-primary px-2.5 py-1.5 text-xs"
                      >
                        <Check className="h-3.5 w-3.5" />
                        Approve
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDecide('rejected')}
                        className="kv-btn-danger px-2.5 py-1.5 text-xs"
                      >
                        <X className="h-3.5 w-3.5" />
                        Reject
                      </button>
                      {selected.status === 'approved' && (
                        <button
                          type="button"
                          onClick={() => setShowPublishBox((v) => !v)}
                          className="kv-btn-moss px-2.5 py-1.5 text-xs"
                        >
                          Record Publication
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>

              {showPublishBox && selected.status === 'approved' && (
                <div className="rounded-xl border border-[#839958]/45 bg-[#839958]/12 p-4 space-y-3">
                  <div className="text-xs font-semibold text-[#0A3323]">
                    Record Article Publication for Repeat-Ticket Tracking
                  </div>
                  <div className="grid gap-3 md:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs font-medium text-[#3B5748]">
                        Publication Date
                      </label>
                      <input
                        type="date"
                        value={publishDate}
                        onChange={(e) => setPublishDate(e.target.value)}
                        className="kv-input w-full px-3 py-1.5 text-xs"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-[#3B5748]">
                        Notes (optional)
                      </label>
                      <input
                        type="text"
                        value={publishNotes}
                        onChange={(e) => setPublishNotes(e.target.value)}
                        placeholder="Help center URL or release note"
                        className="kv-input w-full px-3 py-1.5 text-xs"
                      />
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={handlePublishBrief}
                      className="kv-btn-primary px-3 py-1.5 text-xs"
                    >
                      Confirm Publication
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowPublishBox(false)}
                      className="kv-btn-secondary px-3 py-1.5 text-xs"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              <div>
                <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-[#5C7466]">
                  Suggested Title
                </label>
                <input
                  type="text"
                  required
                  value={form.title}
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                  className="kv-input w-full px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-[#5C7466]">
                  Content Owner
                </label>
                <input
                  type="text"
                  value={form.content_owner}
                  onChange={(e) => setForm({ ...form, content_owner: e.target.value })}
                  className="kv-input w-full px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-[#5C7466]">
                  Problem Statement
                </label>
                <textarea
                  rows={2}
                  required
                  value={form.problem_statement}
                  onChange={(e) => setForm({ ...form, problem_statement: e.target.value })}
                  className="kv-input w-full px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-[#5C7466]">
                  Target Customer Intent
                </label>
                <textarea
                  rows={2}
                  required
                  value={form.target_intent}
                  onChange={(e) => setForm({ ...form, target_intent: e.target.value })}
                  className="kv-input w-full px-3 py-2 text-sm"
                />
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-[#5C7466]">
                    Suggested Headings (one per line)
                  </label>
                  <textarea
                    rows={5}
                    value={form.headingsText}
                    onChange={(e) => setForm({ ...form, headingsText: e.target.value })}
                    className="kv-input w-full px-3 py-2 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-[#5C7466]">
                    Missing Information / NEEDS_HUMAN_INPUT (one per line)
                  </label>
                  <textarea
                    rows={5}
                    value={form.missingText}
                    onChange={(e) => setForm({ ...form, missingText: e.target.value })}
                    className="kv-input w-full px-3 py-2 font-mono text-xs"
                  />
                </div>
              </div>

              <div className="kv-card-subtle p-3.5 text-xs space-y-1">
                <div className="font-semibold text-[#0A3323]">Ticket Evidence</div>
                {(selected.ticket_evidence || []).map((ev, i) => (
                  <div key={i} className="text-[#3B5748]">
                    • {ev}
                  </div>
                ))}
              </div>

              <button
                type="submit"
                disabled={saving}
                className="kv-btn-primary px-4 py-2 text-sm"
              >
                <Save className="h-4 w-4" />
                {saving ? 'Saving...' : 'Save Changes'}
              </button>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
