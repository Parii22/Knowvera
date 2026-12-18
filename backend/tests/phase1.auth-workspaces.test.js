import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { requestApp as request } from './helpers/testRequest.js';

const tempFiles = [];

function createTestApp() {
  const dbPath = path.join(
    os.tmpdir(),
    `kgd-phase1-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`
  );
  tempFiles.push(dbPath);
  return { ...createApp({ SQLITE_DB_PATH: dbPath, NODE_ENV: 'test' }), dbPath };
}

afterEach(() => {
  while (tempFiles.length > 0) {
    const file = tempFiles.pop();
    for (const ext of ['', '-wal', '-shm']) {
      if (fs.existsSync(file + ext)) fs.unlinkSync(file + ext);
    }
  }
});

describe('Phase 1: Auth, Schema Persistence, and Workspace Isolation', () => {
  it('registers, logs in, rejects invalid tokens, and persists across app restarts', async () => {
    const { app, db, dbPath } = createTestApp();

    const reg = await request(app).post('/api/auth/register').send({
      email: 'alice@example.com',
      password: 'Password123!',
      fullName: 'Alice Support',
    });
    expect(reg.status).toBe(201);
    expect(reg.body.accessToken).toBeTruthy();
    expect(reg.body.user.email).toBe('alice@example.com');

    // Duplicate registration rejected
    const dup = await request(app).post('/api/auth/register').send({
      email: 'alice@example.com',
      password: 'Password123!',
    });
    expect(dup.status).toBe(409);

    // Unauthenticated /me rejected
    const unauth = await request(app).get('/api/auth/me');
    expect(unauth.status).toBe(401);

    // Login succeeds
    const login = await request(app).post('/api/auth/login').send({
      email: 'alice@example.com',
      password: 'Password123!',
    });
    expect(login.status).toBe(200);
    const token = login.body.accessToken;

    // Create workspace
    const wsRes = await request(app)
      .post('/api/workspaces')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Acme Support', description: 'Primary KB workspace' });
    expect(wsRes.status).toBe(201);
    const workspaceId = wsRes.body.workspace.id;
    expect(wsRes.body.workspace.role).toBe('owner');

    // Close DB and reopen new app instance on same SQLite file to verify persistence
    db.close();
    const { app: app2, db: db2 } = createApp({ SQLITE_DB_PATH: dbPath, NODE_ENV: 'test' });
    const listRes = await request(app2)
      .get('/api/workspaces')
      .set('Authorization', `Bearer ${token}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.workspaces).toHaveLength(1);
    expect(listRes.body.workspaces[0].id).toBe(workspaceId);
    db2.close();
  });

  it('enforces strict cross-workspace isolation and role permissions', async () => {
    const { app, db } = createTestApp();

    const alice = await request(app).post('/api/auth/register').send({
      email: 'alice@example.com',
      password: 'Password123!',
      fullName: 'Alice',
    });
    const bob = await request(app).post('/api/auth/register').send({
      email: 'bob@example.com',
      password: 'Password123!',
      fullName: 'Bob',
    });

    const aliceToken = alice.body.accessToken;
    const bobToken = bob.body.accessToken;

    const ws = await request(app)
      .post('/api/workspaces')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ name: 'Alice Private Workspace' });
    const wsId = ws.body.workspace.id;

    // Bob cannot see Alice's workspace in list
    const bobList = await request(app)
      .get('/api/workspaces')
      .set('Authorization', `Bearer ${bobToken}`);
    expect(bobList.status).toBe(200);
    expect(bobList.body.workspaces).toHaveLength(0);

    // Bob gets 403 when accessing Alice's workspace directly
    const bobGet = await request(app)
      .get(`/api/workspaces/${wsId}`)
      .set('Authorization', `Bearer ${bobToken}`);
    expect(bobGet.status).toBe(403);

    // Bob gets 403 when trying to update Alice's workspace
    const bobPatch = await request(app)
      .patch(`/api/workspaces/${wsId}`)
      .set('Authorization', `Bearer ${bobToken}`)
      .send({ name: 'Hijacked' });
    expect(bobPatch.status).toBe(403);

    // Alice adds Bob as reviewer
    const addMember = await request(app)
      .post(`/api/workspaces/${wsId}/members`)
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ email: 'bob@example.com', role: 'reviewer' });
    expect(addMember.status).toBe(201);

    // Bob can now read workspace, but cannot change workspace settings (reviewer role)
    const bobGetNow = await request(app)
      .get(`/api/workspaces/${wsId}`)
      .set('Authorization', `Bearer ${bobToken}`);
    expect(bobGetNow.status).toBe(200);

    const bobPatchReviewer = await request(app)
      .patch(`/api/workspaces/${wsId}`)
      .set('Authorization', `Bearer ${bobToken}`)
      .send({ name: 'Renamed' });
    expect(bobPatchReviewer.status).toBe(403);

    // Alice validates invalid weights rejected, valid weights saved
    const badWeights = await request(app)
      .patch(`/api/workspaces/${wsId}`)
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ settings: { weights: { frequency: 0.9, severity: 0.9, recency: 0.9 } } });
    expect(badWeights.status).toBe(400);

    const goodUpdate = await request(app)
      .patch(`/api/workspaces/${wsId}`)
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ settings: { similarityThreshold: 0.82 } });
    expect(goodUpdate.status).toBe(200);
    expect(goodUpdate.body.workspace.settings.similarityThreshold).toBe(0.82);

    // Audit log recorded workspace creation, member addition, and update
    const audit = await request(app)
      .get(`/api/workspaces/${wsId}/audit-logs`)
      .set('Authorization', `Bearer ${aliceToken}`);
    expect(audit.status).toBe(200);
    expect(audit.body.logs.length).toBeGreaterThanOrEqual(3);

    db.close();
  });
});
