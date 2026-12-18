import { useCallback, useEffect, useState } from 'react';
import { Download, ShieldAlert, Upload } from 'lucide-react';
import { apiFetch } from '../api/client.js';
import { useWorkspace } from '../context/WorkspaceContext.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';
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

function downloadRejectedClientCsv(rows) {
  const cols = ['row_number', 'ticket_id', 'subject_preview', 'created_at', 'reason'];
  const esc = (v) => {
    const s = v == null ? '' : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n');
  downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8;' }), 'rejected_ticket_preview.csv');
}

export function TicketImportsPage() {
  const { activeWorkspace } = useWorkspace();

  const [file, setFile] = useState(null);
  const [rejectSensitiveRows, setRejectSensitiveRows] = useState(false);
  const [excludedTicketIds, setExcludedTicketIds] = useState([]);
  const [preview, setPreview] = useState(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [importing, setImporting] = useState(false);

  const [imports, setImports] = useState([]);
  const [ticketsData, setTicketsData] = useState({ total: 0, page: 1, pageSize: 25, items: [] });
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [loadingList, setLoadingList] = useState(true);
  const [error, setError] = useState(null);
  const [successMsg, setSuccessMsg] = useState(null);

  const loadData = useCallback(async () => {
    if (!activeWorkspace) return;
    setLoadingList(true);
    try {
      const [impRes, tktRes] = await Promise.all([
        apiFetch('/tickets/imports'),
        apiFetch(`/tickets?search=${encodeURIComponent(search)}&page=${page}&pageSize=15`),
      ]);
      setImports(impRes.imports || []);
      setTicketsData(tktRes);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoadingList(false);
    }
  }, [activeWorkspace, search, page]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  async function runPreview(selectedFile, nextRejectSensitive, nextExcluded) {
    if (!selectedFile) return;
    setError(null);
    setSuccessMsg(null);
    setPreviewLoading(true);
    try {
      const form = new FormData();
      form.append('file', selectedFile);
      form.append('rejectSensitiveRows', String(nextRejectSensitive));
      form.append('excludedTicketIds', JSON.stringify(nextExcluded));
      const data = await apiFetch('/tickets/preview', { method: 'POST', body: form });
      setPreview(data);
    } catch (err) {
      setPreview(null);
      setError(err.message);
    } finally {
      setPreviewLoading(false);
    }
  }

  async function handleFileSelect(e) {
    const f = e.target.files?.[0] || null;
    setFile(f);
    setExcludedTicketIds([]);
    if (f) {
      await runPreview(f, rejectSensitiveRows, []);
    } else {
      setPreview(null);
    }
  }

  async function handleToggleRejectPii(checked) {
    setRejectSensitiveRows(checked);
    if (file) await runPreview(file, checked, excludedTicketIds);
  }

  async function handleExcludeRow(ticketId) {
    const next = [...excludedTicketIds, ticketId];
    setExcludedTicketIds(next);
    if (file) await runPreview(file, rejectSensitiveRows, next);
  }

  async function handleCommitImport() {
    if (!file || !preview || preview.validCount === 0) return;
    setError(null);
    setImporting(true);
    try {
      const form = new FormData();
      form.append('file', file);
      form.append('rejectSensitiveRows', String(rejectSensitiveRows));
      form.append('excludedTicketIds', JSON.stringify(excludedTicketIds));
      const res = await apiFetch('/tickets/import', { method: 'POST', body: form });
      setSuccessMsg(
        `Imported ${res.validCount} ticket(s). Rejected ${res.rejectedCount} row(s). PII redacted in ${res.piiRedactedCount} row(s).`
      );
      setPreview(null);
      setFile(null);
      setExcludedTicketIds([]);
      await loadData();
    } catch (err) {
      setError(err.message);
    } finally {
      setImporting(false);
    }
  }

  async function handleDownloadTemplate() {
    try {
      const res = await apiFetch('/tickets/template', { rawResponse: true });
      const blob = await res.blob();
      downloadBlob(blob, 'support_tickets_template.csv');
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleDownloadImportRejected(importId) {
    try {
      const res = await apiFetch(`/tickets/imports/${importId}/rejected.csv`, { rawResponse: true });
      const blob = await res.blob();
      downloadBlob(blob, `rejected_tickets_${importId}.csv`);
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#0A3323]/12 pb-5">
        <div>
          <h1 className="kv-page-title">Support Ticket Imports</h1>
          <p className="kv-page-subtitle">
            Import anonymized ticket subjects via CSV or JSON. Conversation bodies are stripped and
            common PII patterns are redacted prior to storage and Knowvera AI analysis.
          </p>
        </div>
        <button
          type="button"
          onClick={handleDownloadTemplate}
          className="kv-btn-secondary px-3.5 py-2 text-sm"
        >
          <Download className="h-4 w-4" />
          Download CSV Template
        </button>
      </div>

      {error && <div className="kv-alert-error px-4 py-3 text-sm">{error}</div>}
      {successMsg && <div className="kv-alert-success px-4 py-3 text-sm">{successMsg}</div>}

      <div className="kv-card p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <label className="kv-btn-primary cursor-pointer px-4 py-2 text-sm">
            <Upload className="h-4 w-4" />
            <span>{file ? file.name : 'Choose Ticket CSV or JSON'}</span>
            <input type="file" accept=".csv,.json" onChange={handleFileSelect} className="hidden" />
          </label>

          <label className="flex items-center gap-2 text-sm text-[#3B5748]">
            <input
              type="checkbox"
              checked={rejectSensitiveRows}
              onChange={(e) => handleToggleRejectPii(e.target.checked)}
              className="rounded border-[#0A3323]/30 accent-[#0A3323]"
            />
            Reject rows containing detected PII (emails, phones, SSNs, cards, IPs)
          </label>
        </div>

        <div className="kv-alert-warning flex items-start gap-2.5 p-3.5 text-xs">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            Privacy Notice: Automated PII redaction removes common patterns but cannot guarantee
            perfect anonymization. Inspect the redacted preview below and exclude any sensitive rows
            before importing.
          </span>
        </div>

        {previewLoading && <p className="text-sm text-[#5C7466]">Validating & scanning for PII...</p>}

        {preview && (
          <div className="space-y-4 border-t border-[#0A3323]/12 pt-4">
            <div className="grid gap-3 sm:grid-cols-4">
              <div className="kv-card-subtle p-3.5">
                <div className="text-xs text-[#5C7466]">Total Rows</div>
                <div className="text-xl font-semibold text-[#0A3323]">{preview.totalRows}</div>
              </div>
              <div className="rounded-xl border border-[#164A2C]/25 bg-[#E5EFE0] p-3.5">
                <div className="text-xs text-[#164A2C]">Valid Rows</div>
                <div className="text-xl font-semibold text-[#164A2C]">{preview.validCount}</div>
              </div>
              <div className="rounded-xl border border-[#7E2620]/25 bg-[#F6E2DF] p-3.5">
                <div className="text-xs text-[#7E2620]">Rejected Rows</div>
                <div className="text-xl font-semibold text-[#7E2620]">{preview.rejectedCount}</div>
              </div>
              <div className="rounded-xl border border-[#6B4411]/25 bg-[#F4E9CC] p-3.5">
                <div className="text-xs text-[#6B4411]">PII Redacted</div>
                <div className="text-xl font-semibold text-[#6B4411]">
                  {preview.piiRedactedCount}
                </div>
              </div>
            </div>

            {preview.strippedBodyColumns?.length > 0 && (
              <p className="text-xs text-[#3B5748]">
                Stripped disallowed body columns: {preview.strippedBodyColumns.join(', ')}
              </p>
            )}

            {preview.validRows.length > 0 && (
              <div>
                <h3 className="mb-2 text-sm font-semibold text-[#0A3323]">
                  Redacted Preview (showing first {Math.min(preview.validRows.length, 15)} valid
                  rows)
                </h3>
                <div className="overflow-x-auto rounded-xl border border-[#0A3323]/14">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#EFECC9] text-[#0A3323]">
                      <tr>
                        <th className="px-3 py-2.5">Ticket ID</th>
                        <th className="px-3 py-2.5">Redacted Subject</th>
                        <th className="px-3 py-2.5">PII Flags</th>
                        <th className="px-3 py-2.5">Created At</th>
                        <th className="px-3 py-2.5 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#0A3323]/10 bg-[#FFFDF7]">
                      {preview.validRows.slice(0, 15).map((r) => (
                        <tr key={r.externalTicketId}>
                          <td className="px-3 py-2 font-mono">{r.externalTicketId}</td>
                          <td className="px-3 py-2 text-[#0A3323]">{r.subjectRedacted}</td>
                          <td className="px-3 py-2">
                            {r.piiFlags.length > 0 ? (
                              <StatusBadge label={r.piiFlags.join(', ')} variant="warning" />
                            ) : (
                              <StatusBadge label="Clean" variant="success" />
                            )}
                          </td>
                          <td className="px-3 py-2 text-[#5C7466]">
                            {r.ticketCreatedAt.slice(0, 10)}
                          </td>
                          <td className="px-3 py-2 text-right">
                            <button
                              type="button"
                              onClick={() => handleExcludeRow(r.externalTicketId)}
                              className="font-medium text-[#7E2620] hover:underline"
                            >
                              Exclude
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {preview.rejectedRows.length > 0 && (
              <div>
                <div className="mb-2 flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-[#7E2620]">
                    Rejected Rows ({preview.rejectedRows.length})
                  </h3>
                  <button
                    type="button"
                    onClick={() => downloadRejectedClientCsv(preview.rejectedRows)}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#0A3323] underline decoration-[#839958] hover:text-[#174B36]"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download Rejected CSV
                  </button>
                </div>
                <div className="max-h-48 overflow-y-auto rounded-xl border border-[#7E2620]/25">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#F6E2DF] text-[#7E2620]">
                      <tr>
                        <th className="px-3 py-2">Row</th>
                        <th className="px-3 py-2">Ticket ID</th>
                        <th className="px-3 py-2">Reason</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#7E2620]/15 bg-[#FFFDF7]">
                      {preview.rejectedRows.map((r, i) => (
                        <tr key={`${r.row_number}-${i}`}>
                          <td className="px-3 py-1.5">{r.row_number}</td>
                          <td className="px-3 py-1.5 font-mono">{r.ticket_id || '—'}</td>
                          <td className="px-3 py-1.5 text-[#7E2620]">{r.reason}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="button"
                disabled={importing || preview.validCount === 0}
                onClick={handleCommitImport}
                className="kv-btn-primary px-4 py-2 text-sm"
              >
                {importing ? 'Importing...' : `Confirm & Import ${preview.validCount} Valid Tickets`}
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="kv-card p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="kv-section-title">Imported Tickets ({ticketsData.total})</h2>
          <input
            type="search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search ticket ID or redacted subject..."
            className="kv-input w-64 px-3 py-1.5 text-sm"
          />
        </div>

        {loadingList ? (
          <p className="text-sm text-[#5C7466]">Loading tickets...</p>
        ) : ticketsData.items.length === 0 ? (
          <p className="kv-empty-state p-5 text-sm">No support tickets imported yet.</p>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-[#0A3323]/15 text-xs uppercase tracking-wide text-[#5C7466]">
                  <tr>
                    <th className="pb-2.5">Ticket ID</th>
                    <th className="pb-2.5">Redacted Subject</th>
                    <th className="pb-2.5">Category</th>
                    <th className="pb-2.5">PII</th>
                    <th className="pb-2.5">Created</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#0A3323]/10">
                  {ticketsData.items.map((t) => (
                    <tr key={t.id} className="hover:bg-[#EFECC9]/35">
                      <td className="py-2.5 pr-3 font-mono text-xs text-[#0A3323]">
                        {stripDemoLabels(t.external_ticket_id)}
                      </td>
                      <td className="py-2.5 pr-3 text-[#0A3323]">{t.subject_redacted}</td>
                      <td className="py-2.5 pr-3 text-xs text-[#5C7466]">{t.category || '—'}</td>
                      <td className="py-2.5 pr-3">
                        {t.pii_flags.length > 0 ? (
                          <StatusBadge label={t.pii_flags.join(', ')} variant="warning" />
                        ) : (
                          <StatusBadge label="Clean" variant="neutral" />
                        )}
                      </td>
                      <td className="py-2.5 text-xs text-[#5C7466]">
                        {t.ticket_created_at?.slice(0, 10)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination
              page={ticketsData.page}
              pageSize={ticketsData.pageSize}
              total={ticketsData.total}
              onPageChange={setPage}
            />
          </>
        )}
      </div>

      <div className="kv-card p-6 space-y-3">
        <h2 className="kv-section-title">Import History</h2>
        {imports.length === 0 ? (
          <p className="text-sm text-[#5C7466]">No ticket imports recorded yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#0A3323]/15 uppercase tracking-wide text-[#5C7466]">
                <tr>
                  <th className="pb-2">Filename</th>
                  <th className="pb-2">Valid / Total</th>
                  <th className="pb-2">Rejected</th>
                  <th className="pb-2">PII Redacted</th>
                  <th className="pb-2">Imported At</th>
                  <th className="pb-2 text-right">Rejected Report</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#0A3323]/10">
                {imports.map((imp) => (
                  <tr key={imp.id}>
                    <td className="py-2.5 font-medium text-[#0A3323]">
                      {stripDemoLabels(imp.filename)}
                    </td>
                    <td className="py-2.5">
                      {imp.valid_rows} / {imp.total_rows}
                    </td>
                    <td className="py-2.5">{imp.rejected_rows}</td>
                    <td className="py-2.5">{imp.pii_redacted_count}</td>
                    <td className="py-2.5 text-[#5C7466]">{imp.created_at?.slice(0, 19)}</td>
                    <td className="py-2.5 text-right">
                      {imp.rejected_rows > 0 ? (
                        <button
                          type="button"
                          onClick={() => handleDownloadImportRejected(imp.id)}
                          className="font-semibold text-[#0A3323] underline decoration-[#839958] hover:text-[#174B36]"
                        >
                          Download CSV
                        </button>
                      ) : (
                        <span className="text-[#5C7466]">None</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
