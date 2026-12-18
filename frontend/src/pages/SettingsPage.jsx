import { useEffect, useState } from 'react';
import { apiFetch } from '../api/client.js';
import { useWorkspace } from '../context/WorkspaceContext.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';

export function SettingsPage() {
  const { activeWorkspace, updateActiveWorkspace } = useWorkspace();

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [similarityThreshold, setSimilarityThreshold] = useState(0.78);
  const [weightFreq, setWeightFreq] = useState(0.5);
  const [weightSeverity, setWeightSeverity] = useState(0.3);
  const [weightRecency, setWeightRecency] = useState(0.2);
  const [contradictionPriorityFloor, setContradictionPriorityFloor] = useState(72);
  const [retentionDays, setRetentionDays] = useState(365);

  const [members, setMembers] = useState([]);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState('reviewer');

  const [saving, setSaving] = useState(false);
  const [inviting, setInviting] = useState(false);
  const [error, setError] = useState(null);
  const [message, setMessage] = useState(null);

  useEffect(() => {
    if (!activeWorkspace) return;
    setName(activeWorkspace.name || '');
    setDescription(activeWorkspace.description || '');
    const s = activeWorkspace.settings || {};
    setSimilarityThreshold(s.similarityThreshold ?? 0.78);
    setWeightFreq(s.weights?.frequency ?? 0.5);
    setWeightSeverity(s.weights?.severity ?? 0.3);
    setWeightRecency(s.weights?.recency ?? 0.2);
    setContradictionPriorityFloor(s.contradictionPriorityFloor ?? 72);
    setRetentionDays(s.retentionDays ?? 365);

    apiFetch(`/workspaces/${activeWorkspace.id}/members`)
      .then((res) => setMembers(res.members || []))
      .catch((err) => setError(err.message));
  }, [activeWorkspace]);

  const canManage = ['owner', 'admin'].includes(activeWorkspace?.role);

  async function handleSaveSettings(e) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setSaving(true);
    try {
      await updateActiveWorkspace({
        name: name.trim(),
        description: description.trim(),
        settings: {
          similarityThreshold: Number(similarityThreshold),
          weights: {
            frequency: Number(weightFreq),
            severity: Number(weightSeverity),
            recency: Number(weightRecency),
          },
          retentionDays: Number(retentionDays),
          contradictionPriorityFloor: Number(contradictionPriorityFloor),
        },
      });
      setMessage('Workspace settings saved.');
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function handleInvite(e) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setInviting(true);
    try {
      const res = await apiFetch(`/workspaces/${activeWorkspace.id}/members`, {
        method: 'POST',
        body: JSON.stringify({ email: inviteEmail.trim(), role: inviteRole }),
      });
      setMembers((prev) => [...prev, res.member]);
      setInviteEmail('');
      setMessage(`Added ${res.member.email} as ${res.member.role}.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setInviting(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="border-b border-[#0A3323]/12 pb-5">
        <h1 className="kv-page-title">Workspace Settings</h1>
        <p className="kv-page-subtitle">
          Configure Knowvera topic grouping sensitivity, priority scoring weights, retention windows,
          and team access.
        </p>
      </div>

      {error && <div className="kv-alert-error px-4 py-3 text-sm">{error}</div>}
      {message && <div className="kv-alert-success px-4 py-3 text-sm">{message}</div>}

      <form onSubmit={handleSaveSettings} className="kv-card space-y-4 p-6">
        <h2 className="kv-section-title">General & Scoring Configuration</h2>

        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-[#5C7466]">
              Workspace Name
            </label>
            <input
              type="text"
              disabled={!canManage}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="kv-input w-full px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-[#5C7466]">
              Retention Policy (days)
            </label>
            <input
              type="number"
              min={7}
              max={3650}
              disabled={!canManage}
              value={retentionDays}
              onChange={(e) => setRetentionDays(e.target.value)}
              className="kv-input w-full px-3 py-2 text-sm"
            />
          </div>
        </div>

        <div>
          <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-[#5C7466]">
            Description
          </label>
          <input
            type="text"
            disabled={!canManage}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="kv-input w-full px-3 py-2 text-sm"
          />
        </div>

        <div className="grid gap-4 md:grid-cols-3 lg:grid-cols-5">
          <div>
            <label className="mb-1 block text-xs font-semibold text-[#5C7466]">
              Topic Grouping Sensitivity (0.10–0.99)
            </label>
            <input
              type="number"
              step="0.01"
              min="0.1"
              max="0.99"
              disabled={!canManage}
              value={similarityThreshold}
              onChange={(e) => setSimilarityThreshold(e.target.value)}
              className="kv-input w-full px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[#5C7466]">
              Frequency Weight
            </label>
            <input
              type="number"
              step="0.05"
              min="0"
              max="1"
              disabled={!canManage}
              value={weightFreq}
              onChange={(e) => setWeightFreq(e.target.value)}
              className="kv-input w-full px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[#5C7466]">
              Severity Weight
            </label>
            <input
              type="number"
              step="0.05"
              min="0"
              max="1"
              disabled={!canManage}
              value={weightSeverity}
              onChange={(e) => setWeightSeverity(e.target.value)}
              className="kv-input w-full px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[#5C7466]">
              Recency Weight
            </label>
            <input
              type="number"
              step="0.05"
              min="0"
              max="1"
              disabled={!canManage}
              value={weightRecency}
              onChange={(e) => setWeightRecency(e.target.value)}
              className="kv-input w-full px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-[#5C7466]">
              Contradiction Priority Floor (0–100)
            </label>
            <input
              type="number"
              step="1"
              min="0"
              max="100"
              disabled={!canManage}
              value={contradictionPriorityFloor}
              onChange={(e) => setContradictionPriorityFloor(e.target.value)}
              className="kv-input w-full px-3 py-2 text-sm"
            />
          </div>
        </div>

        {canManage && (
          <button type="submit" disabled={saving} className="kv-btn-primary px-4 py-2 text-sm">
            {saving ? 'Saving...' : 'Save Settings'}
          </button>
        )}
      </form>

      <div className="kv-card p-6 space-y-4">
        <h2 className="kv-section-title">Workspace Members</h2>

        <ul className="divide-y divide-[#0A3323]/12">
          {members.map((m) => (
            <li key={m.id} className="flex items-center justify-between py-2.5 text-sm">
              <div>
                <div className="font-semibold text-[#0A3323]">{m.full_name || m.email}</div>
                <div className="text-xs text-[#5C7466]">{m.email}</div>
              </div>
              <StatusBadge label={m.role} variant="info" />
            </li>
          ))}
        </ul>

        {canManage && (
          <form onSubmit={handleInvite} className="flex flex-wrap items-end gap-3 pt-2">
            <div className="flex-1 min-w-[200px]">
              <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-[#5C7466]">
                Add Registered User by Email
              </label>
              <input
                type="email"
                required
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="reviewer@company.com"
                className="kv-input w-full px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-[#5C7466]">
                Role
              </label>
              <select
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value)}
                className="kv-input px-3 py-2 text-sm"
              >
                <option value="reviewer">Reviewer</option>
                <option value="admin">Admin</option>
                <option value="member">Member</option>
              </select>
            </div>
            <button type="submit" disabled={inviting} className="kv-btn-primary px-4 py-2 text-sm">
              {inviting ? 'Adding...' : 'Add Member'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
