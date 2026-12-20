// Migrates a throwaway database, so it also proves a fresh install works.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import * as s from './schema.ts';
import { createDb } from './index.ts';

// With no DATABASE_URL, a throwaway server is started, so this never silently skips.
test('workspace isolation and cascades', { timeout: 120_000 }, async () => {
  const server = process.env.DATABASE_URL
    ? undefined
    : await new PostgreSqlContainer('pgvector/pgvector:1.0.0-pg18').start();
  const url = process.env.DATABASE_URL ?? server!.getConnectionUri();
  const name = `meetmind_test_${process.pid}`;
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const testUrl = new URL(url);
  testUrl.pathname = name;
  const db = createDb(testUrl.href);
  try {
    await migrate(db, { migrationsFolder: new URL('../migrations', import.meta.url).pathname });

    const [a, b] = await db
      .insert(s.workspaces)
      .values([{ name: 'a' }, { name: 'b' }])
      .returning();
    const workspaceId = a!.id;
    const [m1, m2] = await db
      .insert(s.meetings)
      .values([
        { workspaceId, title: '1' },
        { workspaceId, title: '2' },
      ])
      .returning();
    const meetingId = m1!.id;
    const [speaker] = await db
      .insert(s.speakers)
      .values({ workspaceId, meetingId, label: 'SPEAKER_00' })
      .returning();
    const segment = { workspaceId, meetingId, startMs: 0, endMs: 1, text: 'hi' };
    await db.insert(s.transcriptSegments).values({ ...segment, speakerId: speaker!.id });
    await db.insert(s.actionItems).values({
      workspaceId,
      meetingId,
      task: 't',
      ownerSpeakerId: speaker!.id,
    });
    const [call] = await db
      .insert(s.llmCalls)
      .values({
        workspaceId,
        meetingId,
        provider: 'p',
        model: 'm',
        promptVersion: '1',
        success: true,
      })
      .returning();
    await db.insert(s.summaries).values({
      workspaceId,
      meetingId,
      promptVersion: 'v',
      content: { tldr: 't', topics: [], overview: '' },
      llmCallId: call!.id,
    });

    const violates = (query: PromiseLike<unknown>) =>
      assert.rejects(
        async () => await query,
        (e: { cause?: { code?: string } }) => e.cause?.code === '23503',
      );
    // workspace b cannot attach a row to workspace a's meeting
    await violates(db.insert(s.transcriptSegments).values({ ...segment, workspaceId: b!.id }));
    // a speaker from meeting 1 cannot be used in meeting 2
    await violates(
      db
        .insert(s.transcriptSegments)
        .values({ ...segment, meetingId: m2!.id, speakerId: speaker!.id }),
    );

    await db.delete(s.workspaces);
    for (const table of [s.meetings, s.speakers, s.transcriptSegments, s.summaries, s.llmCalls]) {
      assert.equal(await db.$count(table), 0);
    }
  } finally {
    await db.$client.end();
    await admin.query(`DROP DATABASE ${name}`);
    await admin.end();
    await server?.stop();
  }
});
