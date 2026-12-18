import { describe, expect, it, beforeEach } from 'vitest';
import {
  getStoredToken,
  getStoredWorkspaceId,
  setStoredToken,
  setStoredWorkspaceId,
} from '../src/api/client.js';

describe('Frontend API Client Storage Helpers', () => {
  beforeEach(() => {
    const store = new Map();
    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };
  });

  it('stores and clears auth token and workspace ID cleanly', () => {
    expect(getStoredToken()).toBeNull();
    setStoredToken('jwt-abc');
    expect(getStoredToken()).toBe('jwt-abc');
    setStoredToken(null);
    expect(getStoredToken()).toBeNull();

    setStoredWorkspaceId('ws-123');
    expect(getStoredWorkspaceId()).toBe('ws-123');
    setStoredWorkspaceId(null);
    expect(getStoredWorkspaceId()).toBeNull();
  });
});
