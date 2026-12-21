import type { S3Client } from '@aws-sdk/client-s3';
import { createDb, mediaFiles, meetings, workspaces } from '@meetmind/db';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { expireAudio } from './retention.js';

let container: Awaited<ReturnType<PostgreSqlContainer['start']>>;
let db: ReturnType<typeof createDb>;

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:1.0.0-pg18').start();
  db = createDb(container.getConnectionUri());
  await migrate(db, {
    migrationsFolder: new URL('../../../packages/db/migrations', import.meta.url).pathname,
  });
}, 120_000);

afterAll(async () => {
  await db?.$client.end();
  await container?.stop();
});

test('only old recordings of finished meetings in a workspace with a setting are deleted', async () => {
  const [keeps, expires] = await db
    .insert(workspaces)
    .values([{ name: 'keeps everything' }, { name: 'expires', audioRetentionDays: 30 }])
    .returning();
  const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);
  const make = async (
    workspaceId: string,
    name: string,
    age: number,
    status: 'ready' | 'processing' = 'ready',
  ) => {
    const [meeting] = await db
      .insert(meetings)
      .values({ workspaceId, title: name, status, createdAt: daysAgo(age) })
      .returning();
    await db.insert(mediaFiles).values({
      workspaceId,
      meetingId: meeting!.id,
      kind: 'raw',
      storageKey: `k/${name}`,
      mime: 'audio/mpeg',
      size: 1,
    });
  };
  await make(keeps!.id, 'no-setting', 400);
  await make(expires!.id, 'old', 31);
  await make(expires!.id, 'recent', 29);
  await make(expires!.id, 'old-but-busy', 90, 'processing');

  const deleted: string[] = [];
  const s3 = {
    send: async (command: { input: { Key: string } }) => void deleted.push(command.input.Key),
  };
  expect(await expireAudio({ db, s3: s3 as unknown as S3Client, bucket: 'b' })).toBe(1);
  expect(deleted).toEqual(['k/old']);
  const left = (await db.select().from(mediaFiles)).map((f) => f.storageKey).sort();
  expect(left).toEqual(['k/no-setting', 'k/old-but-busy', 'k/recent']);
  // the meeting itself stays, only its recording goes
  expect((await db.select().from(meetings)).map((m) => m.title)).toContain('old');
}, 60_000);
