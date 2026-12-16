// One demo user and workspace. Safe to re-run: fixed ids, existing rows are left alone.
import { createDb, memberships, users, workspaces } from './index.js';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set (see .env.example)');

const userId = '00000000-0000-4000-8000-000000000001';
const workspaceId = '00000000-0000-4000-8000-000000000002';

const db = createDb(url);
await db.transaction(async (tx) => {
  await tx
    .insert(users)
    .values({ id: userId, email: 'demo@meetmind.local', name: 'Demo User' })
    .onConflictDoNothing();
  await tx
    .insert(workspaces)
    .values({ id: workspaceId, name: 'Demo Workspace' })
    .onConflictDoNothing();
  await tx.insert(memberships).values({ userId, workspaceId, role: 'owner' }).onConflictDoNothing();
});
await db.$client.end();
console.log('seeded demo user and workspace');
