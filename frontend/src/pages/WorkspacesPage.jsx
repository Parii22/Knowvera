import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  Calendar,
  CheckCircle2,
  FolderGit2,
  LogOut,
  Plus,
  Shield,
  SlidersHorizontal,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { useWorkspace } from '../context/WorkspaceContext.jsx';
import { KnowveraLogo } from '../components/KnowveraLogo.jsx';
import { stripDemoLabels } from '../utils/displayText.js';

export function formatWorkspaceDate(isoString) {
  if (!isoString) return null;
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) return String(isoString).slice(0, 10);
  return parsed.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export function validateWorkspaceName(rawName) {
  const trimmed = String(rawName || '').trim();
  if (trimmed.length < 2) {
    return 'Workspace name must be at least 2 characters.';
  }
  return null;
}

export function WorkspacesPage() {
  const { user, logout } = useAuth();
  const { workspaces, activeWorkspace, loading, error, selectWorkspace, createWorkspace } =
    useWorkspace();
  const navigate = useNavigate();

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState(null);

  async function handleCreate(e) {
    e.preventDefault();
    setFormError(null);
    const validationError = validateWorkspaceName(name);
    if (validationError) {
      setFormError(validationError);
      return;
    }
    setCreating(true);
    try {
      await createWorkspace({ name: name.trim(), description: description.trim() });
      setName('');
      setDescription('');
      navigate('/dashboard');
    } catch (err) {
      setFormError(err.message);
    } finally {
      setCreating(false);
    }
  }

  function handleOpen(ws) {
    selectWorkspace(ws);
    navigate('/dashboard');
  }

  function handleCardKeyDown(e, ws) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      handleOpen(ws);
    }
  }

  return (
    <div className="min-h-screen bg-[#F7F4D5] text-[#0A3323]">
      <div className="mx-auto max-w-[1280px] px-5 py-6 sm:px-8 sm:py-8 lg:px-12">
        {/* Minimal Enterprise Header */}
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-[#0A3323]/12 pb-5">
          <div className="flex flex-wrap items-center gap-4">
            <KnowveraLogo tone="dark" size="md" />
            <span
              aria-hidden="true"
              className="hidden h-5 w-px bg-[#0A3323]/20 sm:inline-block"
            />
            <span className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[#5C7466]">
              Workspace Management
            </span>
          </div>

          <div className="flex items-center gap-4">
            {user?.email && (
              <span className="hidden text-xs font-medium text-[#3B5748] sm:inline">
                {user.email}
              </span>
            )}
            <button
              type="button"
              onClick={logout}
              className="kv-btn-secondary px-3.5 py-2 text-xs font-semibold"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign out
            </button>
          </div>
        </header>

        {/* Left-Aligned Onboarding Introduction */}
        <section className="mt-8 sm:mt-10">
          <h1 className="text-3xl font-semibold tracking-tight text-[#0A3323] sm:text-4xl">
            Good to have you here.
          </h1>
          <h2 className="mt-2 text-lg font-medium text-[#3B5748] sm:text-xl">
            Where would you like to work today?
          </h2>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-[#5C7466]">
            Choose an existing workspace or create a new environment for your team.
          </p>
        </section>

        {error && <div className="kv-alert-error mt-6 px-4 py-3 text-sm">{error}</div>}

        {/* Asymmetric Primary Workspace Canvas + Secondary Creation Panel */}
        <div className="mt-8 grid items-start gap-8 lg:grid-cols-12">
          {/* Primary: Existing Workspaces */}
          <section className="space-y-4 lg:col-span-7 xl:col-span-8">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.14em] text-[#5C7466]">
                <FolderGit2 className="h-4 w-4 text-[#839958]" />
                <span>Existing Workspaces</span>
                {!loading && workspaces.length > 0 && (
                  <span className="rounded-full bg-[#0A3323]/10 px-2 py-0.5 text-[11px] font-semibold text-[#0A3323]">
                    {workspaces.length}
                  </span>
                )}
              </div>
            </div>

            {loading ? (
              <div className="rounded-2xl border border-[#0A3323]/14 bg-[#FCFBF2] p-8 text-sm text-[#5C7466]">
                Loading your Knowvera workspaces...
              </div>
            ) : workspaces.length === 0 ? (
              <div className="kv-empty-state p-8 text-sm leading-relaxed">
                <div className="font-semibold text-[#0A3323]">No workspaces available yet</div>
                <p className="mt-1 text-[#5C7466]">
                  Create your first workspace using the form on the right to begin ingesting
                  anonymized support signals and knowledge-base articles.
                </p>
              </div>
            ) : (
              <div
                className={`grid gap-5 ${
                  workspaces.length > 1 ? 'md:grid-cols-2' : 'grid-cols-1'
                }`}
              >
                {workspaces.map((ws) => {
                  const isActive = activeWorkspace?.id === ws.id;
                  const displayName = stripDemoLabels(ws.name) || ws.name;
                  const createdLabel = formatWorkspaceDate(ws.createdAt);
                  const retentionDays = ws.settings?.retentionDays;

                  return (
                    <div
                      key={ws.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => handleOpen(ws)}
                      onKeyDown={(e) => handleCardKeyDown(e, ws)}
                      aria-label={`Open workspace ${displayName}`}
                      className={`group relative flex flex-col justify-between rounded-2xl border bg-[#0A3323] p-6 sm:p-7 text-[#F7F4D5] transition-all duration-200 cursor-pointer focus:outline-none focus:ring-2 focus:ring-[#839958] focus:ring-offset-2 focus:ring-offset-[#F7F4D5] hover:-translate-y-0.5 hover:bg-[#0E3F2C] ${
                        isActive
                          ? 'border-[#839958] ring-1 ring-[#839958]/60'
                          : 'border-[#839958]/35 hover:border-[#839958]'
                      }`}
                      style={{ boxShadow: 'var(--kv-shadow-modal)' }}
                    >
                      {/* Subtle Top Moss-Green Accent Strip */}
                      <div
                        aria-hidden="true"
                        className="absolute inset-x-6 top-0 h-[3px] rounded-b-full bg-[#839958]"
                      />

                      <div>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            {ws.role && (
                              <span className="inline-flex items-center gap-1 rounded-full border border-[#839958]/55 bg-[#839958]/20 px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-[#F7F4D5]">
                                <Shield className="h-3 w-3 text-[#839958]" />
                                {ws.role}
                              </span>
                            )}
                          </div>

                          {isActive && (
                            <span className="inline-flex items-center gap-1 text-xs font-medium text-[#839958]">
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              Active
                            </span>
                          )}
                        </div>

                        <h3 className="mt-4 text-xl font-semibold tracking-tight text-[#F7F4D5]">
                          {displayName}
                        </h3>

                        {ws.description && (
                          <p className="mt-2 text-sm leading-relaxed text-[#F7F4D5]/80">
                            {ws.description}
                          </p>
                        )}

                        {/* Workspace Metadata from API */}
                        <div className="mt-5 flex flex-wrap gap-x-5 gap-y-2 border-t border-[#F7F4D5]/12 pt-4 text-xs text-[#F7F4D5]/75">
                          {createdLabel && (
                            <span className="inline-flex items-center gap-1.5">
                              <Calendar className="h-3.5 w-3.5 text-[#839958]" />
                              Created {createdLabel}
                            </span>
                          )}
                          {retentionDays !== undefined && (
                            <span className="inline-flex items-center gap-1.5">
                              <SlidersHorizontal className="h-3.5 w-3.5 text-[#839958]" />
                              Retention {retentionDays}d
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="mt-6 flex items-center justify-between gap-3 pt-2">
                        <span className="text-xs text-[#F7F4D5]/60">
                          Workspace-isolated dataset & audit trail
                        </span>
                        <span className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[#839958] px-4 py-2 text-xs font-semibold text-[#0A3323] transition-colors group-hover:bg-[#95AC68]">
                          Open Workspace
                          <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Secondary: Create Workspace Card */}
          <aside className="lg:col-span-5 xl:col-span-4">
            <div className="kv-card p-6 sm:p-7">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#839958]/20 text-[#0A3323]">
                  <Plus className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-base font-semibold text-[#0A3323]">Create Workspace</h2>
                  <p className="text-xs text-[#5C7466]">
                    Start a separate isolated environment
                  </p>
                </div>
              </div>

              {formError && (
                <div className="kv-alert-error mt-4 px-3.5 py-2.5 text-sm">{formError}</div>
              )}

              <form onSubmit={handleCreate} noValidate className="mt-5 space-y-4">
                <div>
                  <label
                    htmlFor="ws-name-input"
                    className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[#5C7466]"
                  >
                    Workspace Name
                  </label>
                  <input
                    id="ws-name-input"
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Acme Support Operations"
                    className="kv-input w-full px-3.5 py-2.5 text-sm"
                  />
                </div>

                <div>
                  <label
                    htmlFor="ws-desc-input"
                    className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[#5C7466]"
                  >
                    Description <span className="font-normal normal-case">(optional)</span>
                  </label>
                  <textarea
                    id="ws-desc-input"
                    rows={3}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Customer support intelligence & documentation governance"
                    className="kv-input w-full px-3.5 py-2.5 text-sm"
                  />
                </div>

                <button
                  type="submit"
                  disabled={creating}
                  className="kv-btn-primary w-full px-4 py-2.5 text-sm"
                >
                  <Plus className="h-4 w-4" />
                  {creating ? 'Creating...' : 'Create Workspace'}
                </button>
              </form>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
