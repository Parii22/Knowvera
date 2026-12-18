import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../src/context/AuthContext.jsx', () => ({
  AuthProvider: ({ children }) => children,
  useAuth: () => ({
    user: { id: 'u1', email: 'demo@kgd.local', fullName: 'Demo Support Lead' },
    authProvider: 'local',
    loading: false,
    login: vi.fn(),
    register: vi.fn(),
    logout: vi.fn(),
  }),
}));

vi.mock('../src/context/WorkspaceContext.jsx', () => ({
  WorkspaceProvider: ({ children }) => children,
  useWorkspace: () => ({
    workspaces: [
      {
        id: 'ws-1',
        name: 'Knowvera Support Workspace',
        slug: 'knowvera-ws',
        role: 'owner',
        settings: {
          similarityThreshold: 0.78,
          weights: { frequency: 0.5, severity: 0.3, recency: 0.2 },
          retentionDays: 365,
          contradictionPriorityFloor: 72,
        },
      },
    ],
    activeWorkspace: {
      id: 'ws-1',
      name: 'Knowvera Support Workspace',
      slug: 'knowvera-ws',
      role: 'owner',
      settings: {
        similarityThreshold: 0.78,
        weights: { frequency: 0.5, severity: 0.3, recency: 0.2 },
        retentionDays: 365,
        contradictionPriorityFloor: 72,
      },
    },
    loading: false,
    error: null,
    selectWorkspace: vi.fn(),
    createWorkspace: vi.fn(),
    updateActiveWorkspace: vi.fn(),
  }),
}));

import { AppShell } from '../src/layouts/AppShell.jsx';
import { KnowveraLogo } from '../src/components/KnowveraLogo.jsx';
import { StatusBadge } from '../src/components/StatusBadge.jsx';
import { ConfirmDialog } from '../src/components/ConfirmDialog.jsx';
import { Pagination } from '../src/components/Pagination.jsx';
import { WorkspacesPage } from '../src/pages/WorkspacesPage.jsx';
import { DashboardPage } from '../src/pages/DashboardPage.jsx';
import { TicketImportsPage } from '../src/pages/TicketImportsPage.jsx';
import { KnowledgeBasePage } from '../src/pages/KnowledgeBasePage.jsx';
import { AnalysisRunsPage } from '../src/pages/AnalysisRunsPage.jsx';
import { TopicClustersPage } from '../src/pages/TopicClustersPage.jsx';
import { KnowledgeGapReportPage } from '../src/pages/KnowledgeGapReportPage.jsx';
import { ArticleMappingDetailsPage } from '../src/pages/ArticleMappingDetailsPage.jsx';
import { OutdatedContradictoryPage } from '../src/pages/OutdatedContradictoryPage.jsx';
import { HumanReviewQueuePage } from '../src/pages/HumanReviewQueuePage.jsx';
import { ArticleBriefEditorPage } from '../src/pages/ArticleBriefEditorPage.jsx';
import { PerformanceTrackingPage } from '../src/pages/PerformanceTrackingPage.jsx';
import { PromptManagementPage } from '../src/pages/PromptManagementPage.jsx';
import { SettingsPage } from '../src/pages/SettingsPage.jsx';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, '..');

describe('Phase 14: Knowvera Brand Identity, Design Tokens & UI Routes', () => {
  it('defines Knowvera CSS tokens, marquee keyframes, and reduced-motion rules', () => {
    const css = fs.readFileSync(path.join(frontendRoot, 'src/index.css'), 'utf8');
    expect(css).toContain('--kv-forest: #0A3323');
    expect(css).toContain('--kv-moss: #839958');
    expect(css).toContain('--kv-beige: #F7F4D5');
    expect(css).toContain('--kv-rosy: #D3968C');
    expect(css).toContain('@keyframes kv-marquee-rtl');
    expect(css).toContain('translate3d(-50%, 0, 0)');
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    expect(css).toContain('pointer-events: none');

    const html = fs.readFileSync(path.join(frontendRoot, 'index.html'), 'utf8');
    expect(html).toContain('Knowvera');
    expect(html).not.toContain('Knowledge Gap Detector');
  });

  it('renders Knowvera LoginPage with seamless RTL marquee behind the card', async () => {
    vi.doMock('../src/context/AuthContext.jsx', () => ({
      AuthProvider: ({ children }) => children,
      useAuth: () => ({
        user: null,
        authProvider: 'local',
        loading: false,
        login: vi.fn(),
        register: vi.fn(),
        logout: vi.fn(),
      }),
    }));
    vi.resetModules();
    const { LoginPage } = await import('../src/pages/LoginPage.jsx');
    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/login']}>
        <LoginPage />
      </MemoryRouter>
    );

    expect(html).toContain('Welcome to Knowvera');
    expect(html).toContain('Your knowledge intelligence workspace awaits.');
    expect(html).toContain('Turn scattered knowledge into clear answers.');
    expect(html).toContain('KNOWVERA — KNOWVERA — KNOWVERA — KNOWVERA —');
    expect(html).toContain('kv-marquee-stage');
    expect(html).toContain('kv-marquee-track');
    expect(html).not.toContain('Knowledge Gap Detector');
    expect(html).not.toContain('>local<');
  });

  it('renders AppShell dark green sidebar and all 14 Knowvera routes without internal technical metadata', () => {
    const shellHtml = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/dashboard']}>
        <AppShell />
      </MemoryRouter>
    );
    expect(shellHtml).toContain('#0A3323');
    expect(shellHtml).toContain('#F7F4D5');
    expect(shellHtml).toContain('Knowvera');
    expect(shellHtml).not.toContain('Knowledge Gap Detector');
    expect(shellHtml).not.toContain('Demo Support Lead');
    expect(shellHtml).toContain('Support Lead');
    expect(shellHtml).not.toContain('Auth:');
    expect(shellHtml).not.toContain('sqlite');
    expect(shellHtml).not.toContain('gemini');
    expect(shellHtml).not.toContain('groq');

    const pages = [
      WorkspacesPage,
      DashboardPage,
      TicketImportsPage,
      KnowledgeBasePage,
      AnalysisRunsPage,
      TopicClustersPage,
      KnowledgeGapReportPage,
      ArticleMappingDetailsPage,
      OutdatedContradictoryPage,
      HumanReviewQueuePage,
      ArticleBriefEditorPage,
      PerformanceTrackingPage,
      PromptManagementPage,
      SettingsPage,
    ];

    for (const Page of pages) {
      const pageHtml = renderToStaticMarkup(
        <MemoryRouter>
          <Page />
        </MemoryRouter>
      );
      expect(pageHtml.length).toBeGreaterThan(100);
      expect(pageHtml).not.toContain('Knowledge Gap Detector');
      expect(pageHtml).not.toContain('Includes DEMO DATA');
      expect(pageHtml).not.toContain('Configured AI');
      expect(pageHtml).not.toContain('Vector Store');
      expect(pageHtml).not.toContain('Prompt Versions Snapshot');
      expect(pageHtml).not.toContain('Connector Architecture');
    }

    const forbiddenUiStrings = [
      'DB:',
      'Auth:',
      'Configured AI:',
      'Vector Store:',
      'Output by',
      'Prompt Versions Snapshot',
      'AI Provider Attribution',
      'Connector Architecture',
      'Centroid Similarity',
      'Vector Similarity',
      'Vector similarity',
      'Run ID:',
      'fallback activated',
    ];
    const auditedFiles = [
      'src/pages/DashboardPage.jsx',
      'src/pages/LoginPage.jsx',
      'src/layouts/AppShell.jsx',
      'src/pages/AnalysisRunsPage.jsx',
      'src/pages/WorkspacesPage.jsx',
      'src/pages/TopicClustersPage.jsx',
      'src/pages/ArticleMappingDetailsPage.jsx',
      'src/pages/KnowledgeBasePage.jsx',
      'src/pages/ArticleBriefEditorPage.jsx',
      'src/pages/SettingsPage.jsx',
    ];
    for (const rel of auditedFiles) {
      const src = fs.readFileSync(path.join(frontendRoot, rel), 'utf8');
      for (const bad of forbiddenUiStrings) {
        expect(src).not.toContain(bad);
      }
    }

    const componentsHtml = renderToStaticMarkup(
      <>
        <KnowveraLogo tone="dark" showTagline />
        <StatusBadge label="Active" variant="accent" />
        <ConfirmDialog open title="Confirm" message="Proceed?" onConfirm={() => {}} onCancel={() => {}} />
        <Pagination page={1} pageSize={10} total={30} onPageChange={() => {}} />
      </>
    );
    expect(componentsHtml).toContain('Knowvera');
    expect(componentsHtml).toContain('Knowledge Intelligence Platform');
  });
});
