import { useCallback, useEffect, useState } from 'react';
import { Download, Edit3, Plus, Trash2, Upload } from 'lucide-react';
import { apiFetch } from '../api/client.js';
import { useWorkspace } from '../context/WorkspaceContext.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';
import { ConfirmDialog } from '../components/ConfirmDialog.jsx';
import { Pagination } from '../components/Pagination.jsx';
import { stripDemoLabels } from '../utils/displayText.js';

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

const EMPTY_FORM = {
  article_id: '',
  title: '',
  content: '',
  category: '',
  article_url: '',
  status: 'published',
  owner: '',
};

export function KnowledgeBasePage() {
  const { activeWorkspace } = useWorkspace();

  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [importing, setImporting] = useState(false);

  const [articlesData, setArticlesData] = useState({ total: 0, page: 1, pageSize: 15, items: [] });
  const [imports, setImports] = useState([]);
  const [connectors, setConnectors] = useState([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);

  const [showManualForm, setShowManualForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [formState, setFormState] = useState(EMPTY_FORM);
  const [savingArticle, setSavingArticle] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [historyArticle, setHistoryArticle] = useState(null);

  const [error, setError] = useState(null);
  const [successMsg, setSuccessMsg] = useState(null);

  const loadData = useCallback(async () => {
    if (!activeWorkspace) return;
    try {
      const [artRes, impRes, connRes] = await Promise.all([
        apiFetch(
          `/articles?search=${encodeURIComponent(search)}&status=${encodeURIComponent(
            statusFilter
          )}&page=${page}&pageSize=15`
        ),
        apiFetch('/articles/imports'),
        apiFetch('/articles/connectors'),
      ]);
      setArticlesData(artRes);
      setImports(impRes.imports || []);
      setConnectors(connRes.connectors || []);
    } catch (err) {
      setError(err.message);
    }
  }, [activeWorkspace, search, statusFilter, page]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  async function handleFileSelect(e) {
    const f = e.target.files?.[0] || null;
    setFile(f);
    setError(null);
    setSuccessMsg(null);
    if (!f) {
      setPreview(null);
      return;
    }
    try {
      const form = new FormData();
      form.append('file', f);
      const data = await apiFetch('/articles/preview', { method: 'POST', body: form });
      setPreview(data);
    } catch (err) {
      setPreview(null);
      setError(err.message);
    }
  }

  async function handleCommitImport() {
    if (!file || !preview || preview.validCount === 0) return;
    setImporting(true);
    setError(null);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await apiFetch('/articles/import', { method: 'POST', body: form });
      setSuccessMsg(`Imported ${res.validCount} article(s). Rejected ${res.rejectedCount} row(s).`);
      setFile(null);
      setPreview(null);
      await loadData();
    } catch (err) {
      setError(err.message);
    } finally {
      setImporting(false);
    }
  }

  async function handleDownloadTemplate() {
    try {
      const res = await apiFetch('/articles/template', { rawResponse: true });
      downloadBlob(await res.blob(), 'knowledge_articles_template.csv');
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleDownloadRejected(importId) {
    try {
      const res = await apiFetch(`/articles/imports/${importId}/rejected.csv`, {
        rawResponse: true,
      });
      downloadBlob(await res.blob(), `rejected_articles_${importId}.csv`);
    } catch (err) {
      setError(err.message);
    }
  }

  function openCreateForm() {
    setEditingId(null);
    setFormState(EMPTY_FORM);
    setShowManualForm(true);
  }

  function openEditForm(article) {
    setEditingId(article.id);
    setFormState({
      article_id: article.external_article_id,
      title: article.title,
      content: article.content,
      category: article.category,
      article_url: article.article_url || '',
      status: article.status,
      owner: article.owner || '',
    });
    setShowManualForm(true);
  }

  async function handleSaveArticle(e) {
    e.preventDefault();
    setSavingArticle(true);
    setError(null);
    setSuccessMsg(null);
    try {
      if (editingId) {
        await apiFetch(`/articles/${editingId}`, {
          method: 'PATCH',
          body: JSON.stringify(formState),
        });
        setSuccessMsg('Article updated (revision history recorded).');
      } else {
        await apiFetch('/articles', {
          method: 'POST',
          body: JSON.stringify(formState),
        });
        setSuccessMsg('Article created.');
      }
      setShowManualForm(false);
      await loadData();
    } catch (err) {
      setError(err.message);
    } finally {
      setSavingArticle(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    try {
      await apiFetch(`/articles/${deleteTarget.id}`, { method: 'DELETE' });
      setSuccessMsg(`Deleted article "${deleteTarget.title}".`);
      setDeleteTarget(null);
      await loadData();
    } catch (err) {
      setError(err.message);
      setDeleteTarget(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#0A3323]/12 pb-5">
        <div>
          <h1 className="kv-page-title">Knowledge Base Repository</h1>
          <p className="kv-page-subtitle">
            Import help-center articles via CSV/JSON or curate articles manually with revision
            history.
          </p>
        </div>
        <div className="flex flex-wrap gap-2.5">
          <button
            type="button"
            onClick={handleDownloadTemplate}
            className="kv-btn-secondary px-3.5 py-2 text-sm"
          >
            <Download className="h-4 w-4" />
            CSV Template
          </button>
          <button
            type="button"
            onClick={openCreateForm}
            className="kv-btn-primary px-3.5 py-2 text-sm"
          >
            <Plus className="h-4 w-4" />
            New Article
          </button>
        </div>
      </div>

      {error && <div className="kv-alert-error px-4 py-3 text-sm">{error}</div>}
      {successMsg && <div className="kv-alert-success px-4 py-3 text-sm">{successMsg}</div>}

      {showManualForm && (
        <form
          onSubmit={handleSaveArticle}
          className="kv-card space-y-4 border-[#839958] p-6"
        >
          <div className="flex items-center justify-between">
            <h2 className="kv-section-title">
              {editingId ? 'Edit Knowledge Article' : 'Create Knowledge Article'}
            </h2>
            <button
              type="button"
              onClick={() => setShowManualForm(false)}
              className="text-xs font-medium text-[#5C7466] hover:text-[#0A3323]"
            >
              Close
            </button>
          </div>

          <div className="grid gap-4 md:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-[#5C7466]">
                Article ID
              </label>
              <input
                type="text"
                required
                disabled={Boolean(editingId)}
                value={formState.article_id}
                onChange={(e) => setFormState({ ...formState, article_id: e.target.value })}
                placeholder="KB-201"
                className="kv-input w-full px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-[#5C7466]">
                Category
              </label>
              <input
                type="text"
                required
                value={formState.category}
                onChange={(e) => setFormState({ ...formState, category: e.target.value })}
                placeholder="Billing"
                className="kv-input w-full px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-[#5C7466]">
                Status
              </label>
              <select
                value={formState.status}
                onChange={(e) => setFormState({ ...formState, status: e.target.value })}
                className="kv-input w-full px-3 py-2 text-sm"
              >
                <option value="published">Published</option>
                <option value="draft">Draft</option>
                <option value="archived">Archived</option>
              </select>
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-3">
            <div className="md:col-span-2">
              <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-[#5C7466]">
                Title
              </label>
              <input
                type="text"
                required
                value={formState.title}
                onChange={(e) => setFormState({ ...formState, title: e.target.value })}
                className="kv-input w-full px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-[#5C7466]">
                Owner (optional)
              </label>
              <input
                type="text"
                value={formState.owner}
                onChange={(e) => setFormState({ ...formState, owner: e.target.value })}
                className="kv-input w-full px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-[#5C7466]">
              Article Content
            </label>
            <textarea
              required
              rows={5}
              value={formState.content}
              onChange={(e) => setFormState({ ...formState, content: e.target.value })}
              className="kv-input w-full px-3 py-2 text-sm"
            />
          </div>

          <button
            type="submit"
            disabled={savingArticle}
            className="kv-btn-primary px-4 py-2 text-sm"
          >
            {savingArticle ? 'Saving...' : editingId ? 'Update Article' : 'Create Article'}
          </button>
        </form>
      )}

      <div className="kv-card p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <label className="kv-btn-primary cursor-pointer px-4 py-2 text-sm">
            <Upload className="h-4 w-4" />
            <span>{file ? file.name : 'Upload Article CSV or JSON'}</span>
            <input type="file" accept=".csv,.json" onChange={handleFileSelect} className="hidden" />
          </label>
          <span className="text-xs text-[#5C7466]">
            Required fields: article_id, title, content, category, last_updated, status
          </span>
        </div>

        {preview && (
          <div className="space-y-3 border-t border-[#0A3323]/12 pt-4">
            <div className="flex flex-wrap gap-4 text-sm">
              <span>Total: {preview.totalRows}</span>
              <span className="font-semibold text-[#164A2C]">Valid: {preview.validCount}</span>
              <span className="font-semibold text-[#7E2620]">Rejected: {preview.rejectedCount}</span>
            </div>
            {preview.rejectedRows.length > 0 && (
              <div className="max-h-40 overflow-y-auto rounded-lg border border-[#7E2620]/25 bg-[#F6E2DF] p-2.5 text-xs text-[#7E2620]">
                {preview.rejectedRows.map((r, idx) => (
                  <div key={idx}>
                    Row {r.row_number} ({r.article_id || 'no-id'}): {r.reason}
                  </div>
                ))}
              </div>
            )}
            <button
              type="button"
              disabled={importing || preview.validCount === 0}
              onClick={handleCommitImport}
              className="kv-btn-primary px-4 py-2 text-sm"
            >
              {importing ? 'Importing...' : `Import ${preview.validCount} Valid Articles`}
            </button>
          </div>
        )}
      </div>

      <div className="kv-card p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="kv-section-title">Knowledge Base Articles ({articlesData.total})</h2>
          <div className="flex flex-wrap gap-2">
            <input
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search title, ID, or content..."
              className="kv-input px-3 py-1.5 text-sm"
            />
            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              className="kv-input px-3 py-1.5 text-sm"
            >
              <option value="">All Statuses</option>
              <option value="published">Published</option>
              <option value="draft">Draft</option>
              <option value="archived">Archived</option>
            </select>
          </div>
        </div>

        {articlesData.items.length === 0 ? (
          <p className="kv-empty-state p-5 text-sm">No knowledge-base articles stored yet.</p>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-[#0A3323]/15 text-xs uppercase tracking-wide text-[#5C7466]">
                  <tr>
                    <th className="pb-2.5">ID</th>
                    <th className="pb-2.5">Title</th>
                    <th className="pb-2.5">Category</th>
                    <th className="pb-2.5">Status</th>
                    <th className="pb-2.5">Ver.</th>
                    <th className="pb-2.5">Updated</th>
                    <th className="pb-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#0A3323]/10">
                  {articlesData.items.map((a) => (
                    <tr key={a.id} className="hover:bg-[#EFECC9]/35">
                      <td className="py-2.5 pr-3 font-mono text-xs text-[#0A3323]">
                        {stripDemoLabels(a.external_article_id)}
                      </td>
                      <td className="py-2.5 pr-3 font-medium text-[#0A3323]">
                        {a.title}
                      </td>
                      <td className="py-2.5 pr-3 text-xs text-[#3B5748]">{a.category}</td>
                      <td className="py-2.5 pr-3">
                        <StatusBadge
                          label={a.status}
                          variant={a.status === 'published' ? 'success' : 'neutral'}
                        />
                      </td>
                      <td className="py-2.5 pr-3 text-xs">
                        <button
                          type="button"
                          onClick={() => setHistoryArticle(a)}
                          className="font-semibold text-[#0A3323] underline decoration-[#839958] hover:text-[#174B36]"
                          title="View revision history"
                        >
                          v{a.version_number}
                        </button>
                      </td>
                      <td className="py-2.5 pr-3 text-xs text-[#5C7466]">
                        {a.last_updated?.slice(0, 10)}
                      </td>
                      <td className="py-2.5 text-right">
                        <div className="inline-flex gap-2.5">
                          <button
                            type="button"
                            onClick={() => openEditForm(a)}
                            className="text-[#0A3323] hover:text-[#839958]"
                            title="Edit article"
                          >
                            <Edit3 className="h-4 w-4" />
                          </button>
                          {['owner', 'admin'].includes(activeWorkspace?.role) && (
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(a)}
                              className="text-[#7E2620] hover:text-[#5E1A15]"
                              title="Delete article"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination
              page={articlesData.page}
              pageSize={articlesData.pageSize}
              total={articlesData.total}
              onPageChange={setPage}
            />
          </>
        )}
      </div>

      <div className="grid gap-6 md:grid-cols-2">
        <div className="kv-card p-6 space-y-3">
          <h2 className="kv-section-title">Import History</h2>
          {imports.length === 0 ? (
            <p className="text-sm text-[#5C7466]">No article imports yet.</p>
          ) : (
            <ul className="divide-y divide-[#0A3323]/10 text-xs">
              {imports.map((imp) => (
                <li key={imp.id} className="flex items-center justify-between py-2.5">
                  <div>
                    <div className="font-medium text-[#0A3323]">{stripDemoLabels(imp.filename)}</div>
                    <div className="text-[#5C7466]">
                      Valid {imp.valid_rows}/{imp.total_rows} · Rejected {imp.rejected_rows}
                    </div>
                  </div>
                  {imp.rejected_rows > 0 && (
                    <button
                      type="button"
                      onClick={() => handleDownloadRejected(imp.id)}
                      className="font-semibold text-[#0A3323] underline decoration-[#839958]"
                    >
                      Rejected CSV
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="kv-card p-6 space-y-3">
          <h2 className="kv-section-title">Data Sources & Integrations</h2>
          <ul className="space-y-2 text-xs">
            {connectors.map((c) => (
              <li
                key={c.id}
                className="flex items-center justify-between rounded-lg border border-[#0A3323]/12 bg-[#FFFDF7] p-3"
              >
                <div>
                  <div className="font-semibold text-[#0A3323]">{c.displayName}</div>
                  <div className="text-[#5C7466]">{c.statusMessage}</div>
                </div>
                <StatusBadge
                  label={c.configured ? 'Ready' : 'Not Configured'}
                  variant={c.configured ? 'success' : 'neutral'}
                />
              </li>
            ))}
          </ul>
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        danger
        title="Delete Knowledge Article"
        message={`Are you sure you want to permanently delete "${deleteTarget?.title}"?`}
        confirmLabel="Delete"
        onConfirm={handleConfirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />

      {historyArticle && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#0A3323]/45 p-4 backdrop-blur-[1px]">
          <div
            className="w-full max-w-lg rounded-2xl border border-[#0A3323]/15 bg-[#FCFBF2] p-6 space-y-4"
            style={{ boxShadow: 'var(--kv-shadow-modal)' }}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-[#0A3323]">
                Revision History — {historyArticle.title} (v{historyArticle.version_number})
              </h3>
              <button
                type="button"
                onClick={() => setHistoryArticle(null)}
                className="text-xs font-medium text-[#5C7466] hover:text-[#0A3323]"
              >
                Close
              </button>
            </div>
            {(!historyArticle.change_history || historyArticle.change_history.length === 0) ? (
              <p className="text-sm text-[#5C7466]">
                No previous revisions yet. Editing this article will record prior versions here.
              </p>
            ) : (
              <ul className="max-h-72 space-y-2 overflow-y-auto text-xs">
                {historyArticle.change_history.map((rev, idx) => (
                  <li
                    key={idx}
                    className="rounded-lg border border-[#0A3323]/14 bg-[#FFFDF7] p-3 space-y-1"
                  >
                    <div className="flex justify-between font-medium text-[#0A3323]">
                      <span>
                        v{rev.version} — {rev.title}
                      </span>
                      <span className="text-[#5C7466]">{rev.changed_at?.slice(0, 19)}</span>
                    </div>
                    <div className="text-[#5C7466]">Status: {rev.status}</div>
                    <div className="text-[#3B5748] line-clamp-3">{rev.content}</div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
