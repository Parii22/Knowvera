import { useState } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  Building2,
  CheckSquare,
  FileEdit,
  FileSpreadsheet,
  GitCompare,
  Layers,
  LayoutDashboard,
  LogOut,
  Menu,
  PlayCircle,
  Settings,
  TerminalSquare,
  TrendingDown,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { useWorkspace } from '../context/WorkspaceContext.jsx';
import { KnowveraLogo } from '../components/KnowveraLogo.jsx';
import { stripDemoLabels } from '../utils/displayText.js';

const NAV_GROUPS = [
  {
    title: 'Overview & Data',
    items: [
      { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
      { to: '/tickets', label: 'Ticket Imports', icon: FileSpreadsheet },
      { to: '/knowledge-base', label: 'Knowledge Base', icon: BookOpen },
      { to: '/analysis-runs', label: 'Analysis Runs', icon: PlayCircle },
    ],
  },
  {
    title: 'Knowledge Intelligence',
    items: [
      { to: '/clusters', label: 'Topic Clusters', icon: Layers },
      { to: '/gaps', label: 'Knowledge Gap Report', icon: BarChart3 },
      { to: '/mappings', label: 'Article Mappings', icon: GitCompare },
      { to: '/maintenance', label: 'Outdated & Conflicts', icon: AlertTriangle },
    ],
  },
  {
    title: 'Workflow & Governance',
    items: [
      { to: '/review-queue', label: 'Human Review Queue', icon: CheckSquare },
      { to: '/briefs', label: 'Article Briefs', icon: FileEdit },
      { to: '/performance', label: 'Performance Tracking', icon: TrendingDown },
      { to: '/prompts', label: 'Prompt Management', icon: TerminalSquare },
      { to: '/workspaces', label: 'Workspaces', icon: Building2 },
      { to: '/settings', label: 'Settings', icon: Settings },
    ],
  },
];

export function AppShell() {
  const { user, logout } = useAuth();
  const { activeWorkspace } = useWorkspace();
  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);

  async function handleLogout() {
    await logout();
    navigate('/login');
  }

  return (
    <div className="flex min-h-screen flex-col lg:flex-row bg-[#F7F4D5] text-[#0A3323]">
      {/* Mobile Top Bar */}
      <header className="flex items-center justify-between border-b border-[#0A3323]/15 bg-[#0A3323] px-4 py-3 text-[#F7F4D5] lg:hidden">
        <Link to="/dashboard" onClick={() => setMobileOpen(false)}>
          <KnowveraLogo tone="light" size="sm" />
        </Link>
        <button
          type="button"
          onClick={() => setMobileOpen((v) => !v)}
          aria-label="Toggle navigation menu"
          className="rounded-md border border-[#F7F4D5]/20 p-1.5 text-[#F7F4D5] hover:bg-[#174B36]"
        >
          {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
        </button>
      </header>

      {/* Deep Forest Dark Green Sidebar */}
      <aside
        className={`${
          mobileOpen ? 'flex' : 'hidden'
        } lg:flex w-full lg:w-68 shrink-0 flex-col bg-[#0A3323] text-[#F7F4D5] border-r border-[#0A3323]/20`}
      >
        <div className="hidden lg:block border-b border-[#F7F4D5]/12 px-5 py-5">
          <Link to="/dashboard" className="block">
            <KnowveraLogo tone="light" size="md" showTagline />
          </Link>
        </div>

        {activeWorkspace && (
          <div className="mx-3 mt-4 rounded-xl border border-[#839958]/35 bg-[#174B36]/65 px-3 py-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-[#F7F4D5]/65">
                Workspace
              </span>
              <span className="rounded bg-[#D3968C]/25 px-1.5 py-0.5 text-[10px] font-medium text-[#F7F4D5] border border-[#D3968C]/40">
                {activeWorkspace.role}
              </span>
            </div>
            <div className="mt-1 truncate text-xs font-semibold text-[#F7F4D5]">
              {stripDemoLabels(activeWorkspace.name)}
            </div>
          </div>
        )}

        <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-4">
          {NAV_GROUPS.map((group, groupIdx) => (
            <div
              key={group.title}
              className={groupIdx > 0 ? 'border-t border-[#F7F4D5]/10 pt-4' : ''}
            >
              <div className="mb-1.5 px-3 text-[10px] font-semibold uppercase tracking-wider text-[#F7F4D5]/55">
                {group.title}
              </div>
              <div className="space-y-0.5">
                {group.items.map((item) => {
                  const Icon = item.icon;
                  return (
                    <NavLink
                      key={item.to}
                      to={item.to}
                      onClick={() => setMobileOpen(false)}
                      className={({ isActive }) =>
                        `flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm transition-colors ${
                          isActive
                            ? 'bg-[#839958] text-[#0A3323] font-semibold shadow-xs'
                            : 'text-[#F7F4D5]/85 font-medium hover:bg-[#174B36] hover:text-[#F7F4D5]'
                        }`
                      }
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      <span className="truncate">{item.label}</span>
                    </NavLink>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        <div className="border-t border-[#F7F4D5]/12 p-4 text-xs">
          <div className="truncate font-semibold text-[#F7F4D5]">
            {stripDemoLabels(user?.fullName) || user?.email}
          </div>
          <div className="truncate text-[#F7F4D5]/70">{user?.email}</div>
          <button
            type="button"
            onClick={handleLogout}
            className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#F7F4D5]/22 bg-[#174B36]/50 px-3 py-2 text-xs font-medium text-[#F7F4D5] transition-colors hover:bg-[#174B36]"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign out
          </button>
        </div>
      </aside>

      {/* Main Editorial Warm Beige Canvas */}
      <main className="flex-1 overflow-y-auto bg-[#F7F4D5] p-5 sm:p-7 lg:p-10">
        <div className="mx-auto max-w-6xl">
          <Outlet />
        </div>
      </main>
    </div>
  );
}
