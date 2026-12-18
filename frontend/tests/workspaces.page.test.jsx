import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

const mockState = {
  user: { id: 'u-1', email: 'demo@kgd.local', fullName: 'Demo Lead' },
  logout: vi.fn(),
  workspaces: [],
  activeWorkspace: null,
  loading: false,
  error: null,
  selectWorkspace: vi.fn(),
  createWorkspace: vi.fn(),
};

vi.mock('../src/context/AuthContext.jsx', () => ({
  AuthProvider: ({ children }) => children,
  useAuth: () => ({
    user: mockState.user,
    logout: mockState.logout,
  }),
}));

vi.mock('../src/context/WorkspaceContext.jsx', () => ({
  WorkspaceProvider: ({ children }) => children,
  useWorkspace: () => ({
    workspaces: mockState.workspaces,
    activeWorkspace: mockState.activeWorkspace,
    loading: mockState.loading,
    error: mockState.error,
    selectWorkspace: mockState.selectWorkspace,
    createWorkspace: mockState.createWorkspace,
  }),
}));

import {
  formatWorkspaceDate,
  validateWorkspaceName,
  WorkspacesPage,
} from '../src/pages/WorkspacesPage.jsx';
import { stripDemoLabels } from '../src/utils/displayText.js';

describe('Knowvera Workspace Selection Page Redesign', () => {
  it('renders enterprise onboarding layout, dark green workspace card, and strips Demo labels cleanly', () => {
    mockState.loading = false;
    mockState.error = null;
    mockState.workspaces = [
      {
        id: 'ws-1',
        name: 'Demo Customer Support Workspace [DEMO DATA]',
        slug: 'ws-support-abc',
        description: 'Customer support workspace populated through the real ingestion and analysis pipeline.',
        role: 'owner',
        createdAt: '2026-12-13T04:50:00Z',
        settings: { similarityThreshold: 0.78, retentionDays: 365 },
      },
      {
        id: 'ws-prod',
        name: 'Enterprise Support Ops',
        slug: 'ent-ops-xyz',
        description: 'Customer documentation governance workspace.',
        role: 'admin',
        createdAt: '2026-12-13T10:00:00Z',
        settings: { similarityThreshold: 0.8, retentionDays: 730 },
      },
    ];
    mockState.activeWorkspace = mockState.workspaces[0];

    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/workspaces']}>
        <WorkspacesPage />
      </MemoryRouter>
    );

    // Wide beige canvas + header + intro copy
    expect(html).toContain('bg-[#F7F4D5]');
    expect(html).toContain('max-w-[1280px]');
    expect(html).toContain('Knowvera');
    expect(html).toContain('Workspace Management');
    expect(html).toContain('Sign out');
    expect(html).toContain('Good to have you here.');
    expect(html).toContain('Where would you like to work today?');
    expect(html).toContain(
      'Choose an existing workspace or create a new environment for your team.'
    );

    // Dark green primary cards + responsive 2-col grid + API metadata + NO visible Demo text
    expect(html).toContain('bg-[#0A3323]');
    expect(html).toContain('md:grid-cols-2');
    expect(html).toContain('Customer Support Workspace');
    expect(html).toContain('Enterprise Support Ops');
    expect(html).not.toContain('DEMO');
    expect(html).not.toContain('Demo Customer Support Workspace');
    expect(html).toContain('Open Workspace');
    expect(html).not.toContain('Threshold 0.78');
    expect(html).not.toContain('ws-support-abc');
    expect(html).toContain('Retention 730d');
    expect(html).toContain('Create Workspace');
    expect(html).not.toContain('Knowledge Gap Detector');
  });

  it('handles empty workspace state cleanly without hardcoded values', () => {
    mockState.workspaces = [];
    mockState.activeWorkspace = null;
    mockState.loading = false;

    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/workspaces']}>
        <WorkspacesPage />
      </MemoryRouter>
    );

    expect(html).toContain('No workspaces available yet');
    expect(html).not.toContain('Customer Support Workspace');
  });

  it('validates workspace names, formats dates, and strips user-facing Demo prefixes cleanly', () => {
    expect(validateWorkspaceName('')).toBe('Workspace name must be at least 2 characters.');
    expect(validateWorkspaceName(' A ')).toBe('Workspace name must be at least 2 characters.');
    expect(validateWorkspaceName('Acme Ops')).toBeNull();

    expect(stripDemoLabels('Demo Customer Support Workspace [DEMO DATA]')).toBe(
      'Customer Support Workspace'
    );
    expect(stripDemoLabels('Demo Customer Support Workspace')).toBe('Customer Support Workspace');
    expect(stripDemoLabels('DEMO-KB-08')).toBe('KB-08');
    expect(stripDemoLabels('demo_tickets_initial.csv')).toBe('tickets_initial.csv');
    expect(stripDemoLabels('Demographics Report')).toBe('Demographics Report');

    expect(formatWorkspaceDate(null)).toBeNull();
    expect(formatWorkspaceDate('2026-12-13T04:50:00Z')).toContain('2026');
  });
});
