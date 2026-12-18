import {
  createDb,
  eq,
  meetings,
  processingJobs,
  speakers,
  summaries,
  transcriptSegments,
  workspaces,
} from '@meetmind/db';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { UnrecoverableError } from 'bullmq';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { StartedTestContainer } from 'testcontainers';
import type { z } from 'zod';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { analyzeStage } from './analyze.js';
import { BadOutput } from './llm.js';

let container: StartedTestContainer;
let db: ReturnType<typeof createDb>;
let workspaceId: string;

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:1.0.0-pg18').start();
  db = createDb((container as unknown as { getConnectionUri(): string }).getConnectionUri());
  await migrate(db, {
    migrationsFolder: new URL('../../../packages/db/migrations', import.meta.url).pathname,
  });
  [{ id: workspaceId }] = (await db.insert(workspaces).values({ name: 'Test' }).returning()) as [
    { id: string },
  ];
}, 120_000);

afterAll(async () => {
  await db?.$client.end();
  await container?.stop();
});

/** 40 minutes of two people, with Priya renamed. */
async function meeting(lines = 480) {
  const [row] = await db.insert(meetings).values({ workspaceId, title: 't' }).returning();
  const meetingId = row!.id;
  await db
    .insert(processingJobs)
    .values({ workspaceId, meetingId, stage: 'analyze', status: 'active' });
  const ids = { workspaceId, meetingId };
  const [priya, sam] = await db
    .insert(speakers)
    .values([
      { ...ids, label: 'SPEAKER_00', displayName: 'Priya' },
      { ...ids, label: 'SPEAKER_01' },
    ])
    .returning();
  if (lines) {
    await db.insert(transcriptSegments).values(
      Array.from({ length: lines }, (_, i) => ({
        ...ids,
        speakerId: (Math.floor(i / 3) % 2 ? sam : priya)!.id,
        startMs: i * 5000,
        endMs: i * 5000 + 4000,
        text: `Point ${i} is about the budget and the dates we agreed for it.`,
      })),
    );
  }
  return ids;
}

/** Stands in for the model: it notes the first time it is shown, and sums up what it is told. */
function fakeLlm(options: { wrongTime?: boolean } = {}) {
  const calls: { task: string; promptVersion: string; prompt: string }[] = [];
  return {
    calls,
    llm: {
      async generateStructured(
        task: string,
        call: { promptVersion: string; prompt: string; schema: z.ZodType },
      ) {
        calls.push({ task, promptVersion: call.promptVersion, prompt: call.prompt });
        const first = /\[(\d\d:\d\d:\d\d)\]/.exec(call.prompt)![1]!;
        const time = options.wrongTime ? '99:00:00' : first;
        const answer = call.promptVersion.startsWith('summary-map')
          ? {
              keyPoints: [{ time, point: 'The budget was discussed.' }],
              topics: [{ time, topic: 'Budget' }],
              quotes: [{ time, speaker: null, quote: 'the budget' }],
            }
          : { tldr: 'They talked budget.', topics: [{ title: 'Budget', time }], overview: 'All.' };
        const parsed = call.schema.safeParse(answer);
        if (!parsed.success) throw new BadOutput(parsed.error.message);
        return { data: parsed.data, callId: null };
      },
    } as never,
  };
}

const run = (ids: { workspaceId: string; meetingId: string }, llm: never, done = {}) =>
  analyzeStage({ db, llm })(ids, new AbortController().signal, {
    done,
    save: async (key, value) => void ((done as Record<string, unknown>)[key] = value),
  });

test('notes on every chunk, one summary from them, with names and versions', async () => {
  const ids = await meeting();
  const { llm, calls } = fakeLlm();
  const done = {};
  await run(ids, llm, done);

  const maps = calls.filter((c) => c.task === 'extract');
  const reduces = calls.filter((c) => c.task === 'summary');
  expect(maps.length).toBeGreaterThan(1);
  expect(reduces).toHaveLength(1);
  expect(maps[0]!.prompt).toContain('] Priya: Point 0');
  expect(maps[0]!.prompt).toContain('] SPEAKER_01: ');
  // The notes of every chunk reach the final call.
  for (let i = 1; i <= maps.length; i++) expect(reduces[0]!.prompt).toContain(`Part ${i} (`);

  const [saved] = await db.select().from(summaries).where(eq(summaries.meetingId, ids.meetingId));
  expect(saved).toMatchObject({
    promptVersion: 'summary-map.v1+summary-reduce.v1',
    content: { tldr: 'They talked budget.', topics: [{ title: 'Budget', timeMs: 0 }] },
  });
  const [job] = await db
    .select()
    .from(processingJobs)
    .where(eq(processingJobs.meetingId, ids.meetingId));
  expect(job!.progress).toBe(100);

  // Again: the finished chunks are not paid for twice, and there is still one summary.
  const again = fakeLlm();
  await run(ids, again.llm, done);
  expect(again.calls.map((c) => c.task)).toEqual(['summary']);
  expect(
    await db.select().from(summaries).where(eq(summaries.meetingId, ids.meetingId)),
  ).toHaveLength(1);
});

test('a time the transcript cannot contain fails the step with the reason', async () => {
  const ids = await meeting(20);
  await expect(run(ids, fakeLlm({ wrongTime: true }).llm)).rejects.toThrow(UnrecoverableError);
  expect(await db.select().from(summaries).where(eq(summaries.meetingId, ids.meetingId))).toEqual(
    [],
  );
});

test('a recording without speech is saved as such, without asking the model', async () => {
  const ids = await meeting(0);
  const { llm, calls } = fakeLlm();
  await run(ids, llm);
  expect(calls).toEqual([]);
  const [saved] = await db.select().from(summaries).where(eq(summaries.meetingId, ids.meetingId));
  expect(saved!.content.tldr).toContain('No speech');
});
