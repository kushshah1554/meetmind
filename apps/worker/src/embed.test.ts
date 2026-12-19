import {
  actionItems,
  createDb,
  eq,
  meetings,
  retrievalChunks,
  speakers,
  transcriptSegments,
  workspaces,
} from '@meetmind/db';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { estimateTokens } from '@meetmind/llm';
import { embedStage } from './embed.js';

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

test('indexes chunks and items once, with the document prefix', async () => {
  const [workspace] = await db.insert(workspaces).values({ name: 'Test' }).returning();
  const workspaceId = workspace!.id;
  const [meeting] = await db
    .insert(meetings)
    .values({ workspaceId, title: 't', recordedAt: new Date('2026-03-04T10:00:00Z') })
    .returning();
  const ids = { workspaceId, meetingId: meeting!.id };
  const [priya] = await db
    .insert(speakers)
    .values({ ...ids, label: 'SPEAKER_00', displayName: 'Priya' })
    .returning();
  await db.insert(transcriptSegments).values(
    Array.from({ length: 100 }, (_, i) => ({
      ...ids,
      speakerId: priya!.id,
      startMs: i * 1000,
      endMs: i * 1000 + 900,
      text: `Sentence number ${i} is about the budget for the office move.`,
    })),
  );
  const [item] = await db
    .insert(actionItems)
    .values([
      { ...ids, task: 'Send the invoice', ownerSpeakerId: priya!.id, verified: true },
      { ...ids, task: 'Made up', verified: false },
    ])
    .returning();

  const sent: string[] = [];
  const embed = embedStage({
    db,
    embed: async (texts) => {
      sent.push(...texts);
      return texts.map(() => Array<number>(768).fill(0.1));
    },
  });
  const run = () => embed(ids, new AbortController().signal, { done: {}, save: async () => {} });
  const stored = () =>
    db.select().from(retrievalChunks).where(eq(retrievalChunks.meetingId, ids.meetingId));

  await run();
  const first = await stored();
  await run();
  const rows = await stored();
  expect(rows).toHaveLength(first.length);
  expect(sent.every((text) => text.startsWith('search_document: '))).toBe(true);

  const chunks = rows.filter((r) => r.kind === 'transcript');
  expect(chunks.length).toBeGreaterThan(1);
  for (const chunk of chunks) {
    expect(estimateTokens(chunk.text)).toBeLessThanOrEqual(500);
    expect(chunk).toMatchObject({ speakers: ['Priya'], meetingDate: '2026-03-04' });
  }
  expect(rows.filter((r) => r.kind === 'action').map((r) => r.text)).toEqual([
    'Action item: Send the invoice (owner Priya)',
  ]);

  await db.delete(actionItems).where(eq(actionItems.id, item!.id));
  expect((await stored()).some((r) => r.kind === 'action')).toBe(false);
});
