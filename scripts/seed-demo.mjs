import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../backend/src/app.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

async function seedDemo() {
  const { db, services, config } = createApp();
  const demoEmail = process.env.DEMO_USER_EMAIL || 'demo@kgd.local';
  const demoPassword = process.env.DEMO_USER_PASSWORD || 'DemoPassword123!';
  const demoWorkspaceName = 'Customer Support Workspace';

  console.log(`Seeding workspace data (db=${config.dbProvider}, ai=${config.aiProvider})...`);

  // Ensure demo user exists
  let user;
  const existingProfile = db.get('SELECT * FROM profiles WHERE email = ?', [demoEmail]);
  if (existingProfile) {
    user = { id: existingProfile.id, email: existingProfile.email, fullName: existingProfile.full_name };
  } else {
    const res = await services.authProvider.register({
      email: demoEmail,
      password: demoPassword,
      fullName: 'Support Lead',
    });
    user = res.user;
  }

  // Safely reset previous workspace if present so seed is idempotent
  const existingWs = db.get('SELECT id FROM workspaces WHERE name IN (?, ?) AND created_by = ?', [
    demoWorkspaceName,
    'Demo Customer Support Workspace [DEMO DATA]',
    user.id,
  ]);
  if (existingWs) {
    db.run('DELETE FROM workspaces WHERE id = ?', [existingWs.id]);
    console.log('Removed previous seeded workspace cleanly.');
  }

  const workspace = services.workspaceService.createWorkspace({
    userId: user.id,
    name: demoWorkspaceName,
    description: 'Customer support workspace populated through the ingestion and analysis pipeline.',
  });

  const ticketsBuffer = fs.readFileSync(path.join(rootDir, 'data/demo/demo_tickets_initial.csv'));
  const ticketImport = services.ticketService.commitImport({
    workspaceId: workspace.id,
    userId: user.id,
    buffer: ticketsBuffer,
    filename: 'demo_tickets_initial.csv',
    mimetype: 'text/csv',
    isDemo: true,
  });
  console.log(`Imported ${ticketImport.validCount} DEMO tickets (PII redacted in ${ticketImport.piiRedactedCount}).`);

  const articlesBuffer = fs.readFileSync(path.join(rootDir, 'data/demo/demo_kb_articles.csv'));
  const articleImport = services.articleService.commitImport({
    workspaceId: workspace.id,
    userId: user.id,
    buffer: articlesBuffer,
    filename: 'demo_kb_articles.csv',
    mimetype: 'text/csv',
    isDemo: true,
  });
  console.log(`Imported ${articleImport.validCount} DEMO KB articles.`);

  // Run the real analysis pipeline (never prepopulate fabricated analysis!)
  const run = services.orchestrator.startRun({
    workspace,
    userId: user.id,
  });
  await services.orchestrator.waitForRun(run.id);

  const completedRun = services.orchestrator.getRun({
    workspaceId: workspace.id,
    runId: run.id,
  });
  console.log(`Demo analysis run ${completedRun.id} finished with status: ${completedRun.status}`);
  console.log(`Login credentials -> Email: ${demoEmail} | Password: ${demoPassword}`);

  db.close();
}

seedDemo().catch((err) => {
  console.error('Demo seed failed:', err);
  process.exit(1);
});
