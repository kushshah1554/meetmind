import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createDb, mediaFiles, meetings, workspaces } from '@meetmind/db';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { UnrecoverableError } from 'bullmq';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { transcribeStage } from './transcribe.js';

let pg: StartedPostgreSqlContainer;
let db: ReturnType<typeof createDb>;
const asked: unknown[] = [];
let status = 200;

// Stands in for the Python service, which has its own tests.
const service = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    asked.push(JSON.parse(body));
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ language: 'en', segments: [] }));
  });
});

beforeAll(async () => {
  pg = await new PostgreSqlContainer('pgvector/pgvector:1.0.0-pg18').start();
  db = createDb(pg.getConnectionUri());
  await migrate(db, {
    migrationsFolder: new URL('../../../packages/db/migrations', import.meta.url).pathname,
  });
  await new Promise<void>((done) => service.listen(0, '127.0.0.1', done));
}, 180_000);

afterAll(async () => {
  service.close();
  await db?.$client.end();
  await pg?.stop();
});

async function meetingWith(files: { kind: 'audio' | 'chunk'; key: string; offsetMs?: number }[]) {
  const [workspace] = await db.insert(workspaces).values({ name: 'Test' }).returning();
  const workspaceId = workspace!.id;
  const [meeting] = await db.insert(meetings).values({ workspaceId, title: 't' }).returning();
  const meetingId = meeting!.id;
  for (const { key, ...file } of files) {
    await db
      .insert(mediaFiles)
      .values({ ...file, workspaceId, meetingId, storageKey: key, mime: 'audio/webm', size: 1 });
  }
  const url = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;
  asked.length = 0;
  const data = { meetingId, workspaceId };
  return () => transcribeStage({ db, url })(data, new AbortController().signal);
}

test('sends each chunk with its offset, in order, and the whole audio only without chunks', async () => {
  await (
    await meetingWith([
      { kind: 'audio', key: 'long/audio' },
      { kind: 'chunk', key: 'long/1', offsetMs: 597_000 },
      { kind: 'chunk', key: 'long/0', offsetMs: 0 },
    ])
  )();
  expect(asked).toEqual([
    { storage_key: 'long/0', offset_ms: 0 },
    { storage_key: 'long/1', offset_ms: 597_000 },
  ]);

  await (
    await meetingWith([{ kind: 'audio', key: 'short/audio' }])
  )();
  expect(asked).toEqual([{ storage_key: 'short/audio', offset_ms: 0 }]);
});

test('retries a service error but not a refused file', async () => {
  const run = await meetingWith([{ kind: 'audio', key: 'x/audio' }]);
  status = 500;
  await expect(run()).rejects.not.toBeInstanceOf(UnrecoverableError);
  status = 404;
  await expect(run()).rejects.toBeInstanceOf(UnrecoverableError);
  status = 200;
});
