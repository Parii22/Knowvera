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
    `kgd-phase2-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`
  );
  tempFiles.push(dbPath);
  return createApp({ SQLITE_DB_PATH: dbPath, NODE_ENV: 'test' });
}

async function setupUserAndWorkspace(app, email = 'ops@example.com') {
  const reg = await request(app).post('/api/auth/register').send({
    email,
    password: 'Password123!',
    fullName: 'Ops Lead',
  });
  const token = reg.body.accessToken;
  const ws = await request(app)
    .post('/api/workspaces')
    .set('Authorization', `Bearer ${token}`)
    .send({ name: 'Support Ops' });
  return { token, workspaceId: ws.body.workspace.id };
}

afterEach(() => {
  while (tempFiles.length > 0) {
    const file = tempFiles.pop();
    for (const ext of ['', '-wal', '-shm']) {
      if (fs.existsSync(file + ext)) fs.unlinkSync(file + ext);
    }
  }
});

describe('Phase 2: Ticket & Knowledge Base Ingestion, Validation, and Privacy', () => {
  it('validates CSV uploads, rejects malformed rows, redacts PII, and exports rejected CSV', async () => {
    const { app, db } = createTestApp();
    const { token, workspaceId } = await setupUserAndWorkspace(app);

    // Download template
    const tpl = await request(app)
      .get('/api/tickets/template')
      .set('Authorization', `Bearer ${token}`);
    expect(tpl.status).toBe(200);
    expect(tpl.text).toContain('ticket_id,subject,category,created_at,status,priority');

    // Missing required column
    const badColsCsv = 'ticket_id,category\nT1,Billing\n';
    const badColsRes = await request(app)
      .post('/api/tickets/preview')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId)
      .attach('file', badColsCsv, 'bad.csv');
    expect(badColsRes.status).toBe(400);
    expect(badColsRes.body.error.message).toContain('Missing required ticket columns');

    // Disallowed extension (.exe) must be rejected
    const exeRes = await request(app)
      .post('/api/tickets/preview')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId)
      .attach('file', 'ticket_id,subject,created_at\nT1,hi,2026-11-01', 'payload.exe');
    expect(exeRes.status).toBe(400);
    expect(exeRes.body.error.message).toContain('Unsupported file format');

    // Mixed valid, duplicate, bad date, empty subject, PII email & phone, and disallowed body column
    const mixedCsv = [
      'ticket_id,subject,category,created_at,status,priority,body',
      'T-101,"Cannot login from alice.smith@acme.org or +1-555-234-5678",Auth,2026-11-01T10:00:00Z,open,high,"SECRET FULL BODY CONVERSATION"',
      'T-101,"Duplicate ID in same file",Auth,2026-11-01T11:00:00Z,open,low,"body"',
      'T-102,"",Billing,2026-11-02T10:00:00Z,open,medium,"body"',
      'T-103,"Bad date ticket",Billing,not-a-date,open,low,"body"',
      'T-104,"How to export quarterly invoices as PDF",Billing,2026-11-03T10:00:00Z,closed,low,"body"',
    ].join('\n');

    // Preview with redaction (default)
    const preview = await request(app)
      .post('/api/tickets/preview')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId)
      .attach('file', mixedCsv, 'tickets.csv');
    expect(preview.status).toBe(200);
    expect(preview.body.totalRows).toBe(5);
    expect(preview.body.validCount).toBe(2);
    expect(preview.body.rejectedCount).toBe(3);
    expect(preview.body.piiRedactedCount).toBe(1);
    expect(preview.body.strippedBodyColumns).toContain('body');

    const redactedRow = preview.body.validRows.find((r) => r.externalTicketId === 'T-101');
    expect(redactedRow.subjectRedacted).toContain('[REDACTED_EMAIL]');
    expect(redactedRow.subjectRedacted).toContain('[REDACTED_PHONE]');
    expect(redactedRow.subjectRedacted).not.toContain('alice.smith@acme.org');
    expect(redactedRow.subjectRedacted).not.toContain('555-234-5678');

    // Commit import
    const imported = await request(app)
      .post('/api/tickets/import')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId)
      .attach('file', mixedCsv, 'tickets.csv');
    expect(imported.status).toBe(201);
    expect(imported.body.validCount).toBe(2);
    expect(imported.body.rejectedCount).toBe(3);

    // Ensure raw PII & body never stored in DB
    const stored = db.all('SELECT * FROM support_tickets WHERE workspace_id = ?', [workspaceId]);
    expect(stored).toHaveLength(2);
    const serialized = JSON.stringify(stored);
    expect(serialized).not.toContain('alice.smith@acme.org');
    expect(serialized).not.toContain('555-234-5678');
    expect(serialized).not.toContain('SECRET FULL BODY CONVERSATION');

    // Download rejected CSV report
    const rejCsv = await request(app)
      .get(`/api/tickets/imports/${imported.body.importId}/rejected.csv`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId);
    expect(rejCsv.status).toBe(200);
    expect(rejCsv.text).toContain('Duplicate ticket_id within uploaded file');
    expect(rejCsv.text).toContain('Empty subject');
    expect(rejCsv.text).toContain('Malformed created_at date');

    // Re-importing T-104 detects duplicate against existing DB
    const dupDbRes = await request(app)
      .post('/api/tickets/preview')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId)
      .send({
        records: [
          {
            ticket_id: 'T-104',
            subject: 'Already imported ticket',
            created_at: '2026-11-04T10:00:00Z',
          },
          {
            ticket_id: 'T-105',
            subject: 'Call me at 415-890-1234 regarding refund',
            created_at: '2026-11-04T12:00:00Z',
          },
        ],
        rejectSensitiveRows: true,
      });
    expect(dupDbRes.status).toBe(200);
    expect(dupDbRes.body.validCount).toBe(0);
    expect(dupDbRes.body.rejectedCount).toBe(2);
    expect(dupDbRes.body.rejectedRows[0].reason).toContain('already exists');
    expect(dupDbRes.body.rejectedRows[1].reason).toContain('Sensitive PII detected');

    db.close();
  });

  it('imports KB articles via JSON/CSV, supports manual CRUD with version history, and isolates workspaces', async () => {
    const { app, db } = createTestApp();
    const { token: tokenA, workspaceId: wsA } = await setupUserAndWorkspace(app, 'a@example.com');
    const { token: tokenB, workspaceId: wsB } = await setupUserAndWorkspace(app, 'b@example.com');

    // Import KB JSON
    const imp = await request(app)
      .post('/api/articles/import')
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Workspace-Id', wsA)
      .send({
        records: [
          {
            article_id: 'KB-01',
            title: 'Two-Factor Setup',
            content: 'Enable 2FA in account security settings.',
            category: 'Auth',
            last_updated: '2026-10-01T00:00:00Z',
            status: 'published',
          },
          {
            article_id: 'KB-02',
            title: 'Broken Status Article',
            content: 'Invalid status',
            category: 'Auth',
            last_updated: '2026-10-01T00:00:00Z',
            status: 'unknown_status',
          },
        ],
      });
    expect(imp.status).toBe(201);
    expect(imp.body.validCount).toBe(1);
    expect(imp.body.rejectedCount).toBe(1);

    // Manual create & edit (verifies version increment + change_history)
    const created = await request(app)
      .post('/api/articles')
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Workspace-Id', wsA)
      .send({
        article_id: 'KB-03',
        title: 'Invoice Download Guide',
        content: 'Go to Billing > Invoices to download PDF.',
        category: 'Billing',
        status: 'draft',
      });
    expect(created.status).toBe(201);
    const articleId = created.body.article.id;
    expect(created.body.article.version_number).toBe(1);

    const updated = await request(app)
      .patch(`/api/articles/${articleId}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Workspace-Id', wsA)
      .send({
        title: 'Invoice & VAT Download Guide',
        status: 'published',
      });
    expect(updated.status).toBe(200);
    expect(updated.body.article.version_number).toBe(2);
    expect(updated.body.article.change_history).toHaveLength(1);
    expect(updated.body.article.change_history[0].title).toBe('Invoice Download Guide');

    // Workspace isolation check: user B cannot see workspace A's articles
    const listB = await request(app)
      .get('/api/articles')
      .set('Authorization', `Bearer ${tokenB}`)
      .set('X-Workspace-Id', wsB);
    expect(listB.status).toBe(200);
    expect(listB.body.total).toBe(0);

    // Cross-workspace access rejected with 403
    const crossAccess = await request(app)
      .get(`/api/articles/${articleId}`)
      .set('Authorization', `Bearer ${tokenB}`)
      .set('X-Workspace-Id', wsA);
    expect(crossAccess.status).toBe(403);

    // Connectors list
    const conn = await request(app)
      .get('/api/articles/connectors')
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Workspace-Id', wsA);
    expect(conn.status).toBe(200);
    expect(conn.body.connectors.map((c) => c.id)).toEqual([
      'csv_json',
      'zendesk',
      'freshdesk',
      'intercom',
    ]);

    db.close();
  });
});
