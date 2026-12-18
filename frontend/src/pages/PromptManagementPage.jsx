import { useEffect, useState } from 'react';
import { apiFetch } from '../api/client.js';
import { useWorkspace } from '../context/WorkspaceContext.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';

const SAMPLE_PAYLOADS = {
  topic_clustering: {
    tickets: [
      { ticket_id: 'TEST-1', subject: 'Cannot reset password with expired 2FA code' },
      { ticket_id: 'TEST-2', subject: 'Locked out after losing two-factor authenticator' },
    ],
  },
  article_coverage: {
    topic: {
      topic_name: 'VAT Invoice Download Issues',
      topic_description: 'Customers asking how to download VAT invoices as PDF.',
      representative_questions: ['How do I download VAT tax invoice PDF with company EIN'],
      relevant_keywords: ['vat', 'invoice', 'pdf'],
      ticket_frequency: 5,
    },
    candidate_articles: [
      {
        article_id: 'KB-BILL',
        title: 'Viewing Monthly Billing Statements',
        content: 'Open Account Settings > Billing to view monthly statements.',
        similarity_score: 0.65,
      },
    ],
  },
  contradiction_staleness: {
    reference_date: '2026-12-01T00:00:00Z',
    articles: [
      {
        article_id: 'A1',
        title: 'Standard Refund Policy',
        category: 'Refunds',
        last_updated: '2026-09-01T00:00:00Z',
        status: 'published',
        content: 'Refunds are available within 30 days of purchase.',
      },
      {
        article_id: 'A2',
        title: 'Annual Refund Policy',
        category: 'Refunds',
        last_updated: '2026-10-01T00:00:00Z',
        status: 'published',
        content: 'Annual plan refunds must be requested within 14 days of purchase.',
      },
    ],
  },
  article_brief: {
    gap: {
      gap_type: 'coverage_gap',
      coverage_status: 'MISSING',
      priority_score: 88,
      missing_information: ['Webhook 429 retry headers and exponential backoff guidance'],
    },
    topic: {
      topic_name: 'Webhook 429 Rate Limit Errors',
      topic_description: 'Recurring API questions about 429 rate limits on webhooks.',
      representative_questions: ['How to handle 429 rate limit retry headers in webhook API'],
      relevant_keywords: ['webhook', '429', 'retry'],
      ticket_frequency: 12,
    },
    related_articles: [],
  },
};

export function PromptManagementPage() {
  const { activeWorkspace } = useWorkspace();
  const [prompts, setPrompts] = useState([]);
  const [selected, setSelected] = useState(null);
  const [testPayload, setTestPayload] = useState(
    JSON.stringify(
      {
        tickets: [
          { ticket_id: 'TEST-1', subject: 'Cannot reset password with expired 2FA code' },
          { ticket_id: 'TEST-2', subject: 'Locked out after losing two-factor authenticator' },
        ],
      },
      null,
      2
    )
  );
  const [testOutput, setTestOutput] = useState(null);
  const [testing, setTesting] = useState(false);

  const [newVersion, setNewVersion] = useState('');
  const [sysText, setSysText] = useState('');
  const [usrText, setUsrText] = useState('');
  const [error, setError] = useState(null);
  const [message, setMessage] = useState(null);

  useEffect(() => {
    if (!activeWorkspace) return;
    apiFetch('/prompts')
      .then((res) => {
        const list = res.prompts || [];
        setPrompts(list);
        if (list.length > 0) {
          selectPrompt(list[0]);
        }
      })
      .catch((err) => setError(err.message));
  }, [activeWorkspace]);

  function selectPrompt(p) {
    setSelected(p);
    setSysText(p.system_instruction);
    setUsrText(p.user_template);
    setNewVersion(`${p.version}-custom`);
    setTestPayload(JSON.stringify(SAMPLE_PAYLOADS[p.prompt_key] || {}, null, 2));
    setTestOutput(null);
  }

  async function handleSaveVersion(e) {
    e.preventDefault();
    if (!selected) return;
    setError(null);
    setMessage(null);
    try {
      const res = await apiFetch(`/prompts/${selected.prompt_key}/versions`, {
        method: 'POST',
        body: JSON.stringify({
          version: newVersion,
          systemInstruction: sysText,
          userTemplate: usrText,
        }),
      });
      const updatedList = await apiFetch('/prompts');
      setPrompts(updatedList.prompts || []);
      setSelected(res.prompt);
      setMessage(`Saved and activated ${res.prompt.prompt_key} v${res.prompt.version}.`);
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleTestPrompt() {
    if (!selected) return;
    setError(null);
    setTesting(true);
    try {
      const parsed = JSON.parse(testPayload);
      const res = await apiFetch(`/prompts/${selected.prompt_key}/test`, {
        method: 'POST',
        body: JSON.stringify({ payload: parsed }),
      });
      const {
        providerName: _p,
        modelName: _m,
        fallbackActivated: _f,
        usage: _u,
        latencyMs: _l,
        rawText: _r,
        ...cleanOutput
      } = res || {};
      setTestOutput(cleanOutput.output ?? cleanOutput);
    } catch (err) {
      setError(err.message);
    } finally {
      setTesting(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="border-b border-[#0A3323]/12 pb-5">
        <h1 className="kv-page-title">Prompt Management</h1>
        <p className="kv-page-subtitle">
          Inspect, customize, and test Knowvera’s analysis prompt templates.
        </p>
      </div>

      {error && <div className="kv-alert-error px-4 py-3 text-sm">{error}</div>}
      {message && <div className="kv-alert-success px-4 py-3 text-sm">{message}</div>}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="kv-card p-4 space-y-2">
          <h2 className="text-sm font-semibold text-[#0A3323]">Prompt Templates</h2>
          {prompts.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => selectPrompt(p)}
              className={`w-full rounded-xl border p-3 text-left text-xs transition-colors ${
                selected?.id === p.id
                  ? 'border-[#839958] bg-[#839958]/12'
                  : 'border-[#0A3323]/12 bg-[#FFFDF7] hover:bg-[#EFECC9]/45'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="font-mono font-semibold text-[#0A3323]">{p.prompt_key}</span>
                <StatusBadge
                  label={p.is_active ? `Active v${p.version}` : `v${p.version}`}
                  variant={p.is_active ? 'success' : 'neutral'}
                />
              </div>
              <div className="mt-1 text-[#3B5748]">{p.name}</div>
            </button>
          ))}
        </div>

        {selected && (
          <div className="space-y-6 lg:col-span-2">
            <form onSubmit={handleSaveVersion} className="kv-card p-6 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="kv-section-title">
                  {selected.name} ({selected.prompt_key})
                </h2>
                <StatusBadge label={`v${selected.version}`} variant="info" />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-[#5C7466]">
                  System Instruction
                </label>
                <textarea
                  rows={4}
                  value={sysText}
                  onChange={(e) => setSysText(e.target.value)}
                  className="kv-input w-full px-3 py-2 text-xs"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-[#5C7466]">
                  User Prompt Template (must keep {'{{payload}}'})
                </label>
                <textarea
                  rows={3}
                  value={usrText}
                  onChange={(e) => setUsrText(e.target.value)}
                  className="kv-input w-full px-3 py-2 font-mono text-xs"
                />
              </div>

              {['owner', 'admin'].includes(activeWorkspace?.role) && (
                <div className="flex flex-wrap items-end gap-3">
                  <div>
                    <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-[#5C7466]">
                      New Version Tag
                    </label>
                    <input
                      type="text"
                      value={newVersion}
                      onChange={(e) => setNewVersion(e.target.value)}
                      className="kv-input px-3 py-1.5 text-sm"
                    />
                  </div>
                  <button type="submit" className="kv-btn-primary px-4 py-1.5 text-sm">
                    Save & Activate Version
                  </button>
                </div>
              )}
            </form>

            <div className="kv-card p-6 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[#0A3323]">Independent Prompt Test</h3>
                <button
                  type="button"
                  disabled={testing}
                  onClick={handleTestPrompt}
                  className="kv-btn-moss px-3 py-1.5 text-xs"
                >
                  {testing ? 'Running...' : 'Run Prompt Test'}
                </button>
              </div>
              <textarea
                rows={6}
                value={testPayload}
                onChange={(e) => setTestPayload(e.target.value)}
                className="kv-input w-full px-3 py-2 font-mono text-xs"
              />
              {testOutput && (
                <pre className="max-h-64 overflow-auto rounded-lg bg-[#0A3323] p-3.5 text-xs text-[#F7F4D5]">
                  {JSON.stringify(testOutput, null, 2)}
                </pre>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
