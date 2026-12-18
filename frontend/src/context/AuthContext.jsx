import { createContext, useContext, useEffect, useState } from 'react';
import { apiFetch, getStoredToken, setStoredToken, setStoredWorkspaceId } from '../api/client.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [authProvider, setAuthProvider] = useState('local');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    async function bootstrap() {
      try {
        const cfg = await apiFetch('/auth/config', { omitWorkspaceHeader: true });
        if (active && cfg?.provider) setAuthProvider(cfg.provider);
      } catch {
        // Ignore if backend unreachable during initial render
      }

      const token = getStoredToken();
      if (!token) {
        if (active) setLoading(false);
        return;
      }

      try {
        const data = await apiFetch('/auth/me', { omitWorkspaceHeader: true });
        if (active) setUser(data.user);
      } catch {
        setStoredToken(null);
        setStoredWorkspaceId(null);
      } finally {
        if (active) setLoading(false);
      }
    }
    bootstrap();
    return () => {
      active = false;
    };
  }, []);

  async function login({ email, password }) {
    const data = await apiFetch('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
      omitWorkspaceHeader: true,
    });
    setStoredToken(data.accessToken);
    setUser(data.user);
    return data;
  }

  async function register({ email, password, fullName }) {
    const data = await apiFetch('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email, password, fullName }),
      omitWorkspaceHeader: true,
    });
    if (data.accessToken) {
      setStoredToken(data.accessToken);
      setUser(data.user);
    }
    return data;
  }

  async function logout() {
    try {
      await apiFetch('/auth/logout', { method: 'POST', omitWorkspaceHeader: true });
    } catch {
      // ignore
    }
    setStoredToken(null);
    setStoredWorkspaceId(null);
    setUser(null);
  }

  return (
    <AuthContext.Provider value={{ user, authProvider, loading, login, register, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
