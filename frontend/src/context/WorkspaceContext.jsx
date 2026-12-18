import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiFetch, getStoredWorkspaceId, setStoredWorkspaceId } from '../api/client.js';
import { useAuth } from './AuthContext.jsx';

const WorkspaceContext = createContext(null);

export function WorkspaceProvider({ children }) {
  const { user } = useAuth();
  const [workspaces, setWorkspaces] = useState([]);
  const [activeWorkspace, setActiveWorkspace] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const refreshWorkspaces = useCallback(async () => {
    if (!user) {
      setWorkspaces([]);
      setActiveWorkspace(null);
      return [];
    }
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch('/workspaces', { omitWorkspaceHeader: true });
      const list = data.workspaces || [];
      setWorkspaces(list);

      const savedId = getStoredWorkspaceId();
      const matched = list.find((w) => w.id === savedId) || null;
      setActiveWorkspace(matched);
      if (!matched && savedId) {
        setStoredWorkspaceId(null);
      }
      return list;
    } catch (err) {
      setError(err.message);
      return [];
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    refreshWorkspaces();
  }, [refreshWorkspaces]);

  function selectWorkspace(workspace) {
    setActiveWorkspace(workspace);
    setStoredWorkspaceId(workspace?.id || null);
  }

  async function createWorkspace({ name, description }) {
    const data = await apiFetch('/workspaces', {
      method: 'POST',
      body: JSON.stringify({ name, description }),
      omitWorkspaceHeader: true,
    });
    const created = data.workspace;
    setWorkspaces((prev) => [created, ...prev]);
    selectWorkspace(created);
    return created;
  }

  async function updateActiveWorkspace(payload) {
    if (!activeWorkspace) throw new Error('No active workspace selected.');
    const data = await apiFetch(`/workspaces/${activeWorkspace.id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    const updated = data.workspace;
    setWorkspaces((prev) => prev.map((w) => (w.id === updated.id ? updated : w)));
    setActiveWorkspace(updated);
    return updated;
  }

  return (
    <WorkspaceContext.Provider
      value={{
        workspaces,
        activeWorkspace,
        loading,
        error,
        refreshWorkspaces,
        selectWorkspace,
        createWorkspace,
        updateActiveWorkspace,
      }}
    >
      {children}
    </WorkspaceContext.Provider>
  );
}

export function useWorkspace() {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error('useWorkspace must be used inside WorkspaceProvider');
  return ctx;
}
