import {
  actionItems,
  and,
  asc,
  createDb,
  decisions,
  eq,
  meetings,
  processingJobs,
  speakers,
  summaries,
  transcriptSegments,
  workspaces,
} from '@meetmind/db';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { StartedTestContainer } from 'testcontainers';
import type { z } from 'zod';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { analyzeStage } from './analyze.js';
import { BadOutput } from '@meetmind/llm';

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
const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

function fakeLlm(options: { wrongTime?: boolean } = {}) {
  const seen: string[] = []; // the lines that got an action item
  const calls: { task: string; promptVersion: string; prompt: string }[] = [];
  return {
    calls,
    seen,
    llm: {
      async generateStructured(
        task: string,
        call: { promptVersion: string; prompt: string; schema: z.ZodType },
      ) {
        calls.push({ task, promptVersion: call.promptVersion, prompt: call.prompt });
        if (call.promptVersion === 'action-items.v1') {
          // Commitments on the first few lines and the last one: the overlap makes repeats.
          const said = [
            ...call.prompt.matchAll(/\[(\d\d:\d\d:\d\d)\] \S+: (Point (\d+) is about the budget)/g),
          ];
          const picks = [...said.slice(0, 8), said.at(-1)!];
          const items = picks.map(([, time, quote, n]) => ({
            task: `Do thing ${n}`,
            owner: 'Priya',
            dueDate: tomorrow,
            priority: null,
            time,
            quote,
          }));
          if (calls.filter((c) => c.promptVersion === 'action-items.v1').length === 1) {
            items.push(
              { ...items[0]!, task: 'Hire ten people', quote: 'We will hire ten people' },
              { ...items[0]!, task: 'Zed thing', owner: 'Zed' },
              { ...items[0]!, task: 'Sam thing', owner: 'SPEAKER_01' },
              { ...items[0]!, task: 'Idle thing' },
            );
          }
          seen.push(...picks.map((p) => p[3]!));
          const parsed = call.schema.safeParse({ items });
          if (!parsed.success) throw new BadOutput(parsed.error.message);
          return { data: parsed.data, callId: null };
        }
        if (call.promptVersion === 'action-check.v1') {
          const tasks = [...call.prompt.matchAll(/^(\d+)\. Task: (.*)$/gm)];
          const verdicts = tasks.map(([, item, task]) => ({
            item: Number(item),
            why: '',
            keep: task !== 'Idle thing',
          }));
          return { data: call.schema.parse({ verdicts }), callId: null };
        }
        const first = /\[(\d\d:\d\d:\d\d)\]/.exec(call.prompt)![1]!;
        if (call.promptVersion === 'decisions.v1') {
          const [, , line, n] = /\[(\d\d:\d\d:\d\d)\] \S+: (Point (\d+) is about the budget)/.exec(
            call.prompt,
          )!;
          const parsed = call.schema.safeParse({
            decisions: [
              { text: `Decide ${n}`, decidedBy: ['Priya', 'Zed'], time: first, quote: line },
            ],
            questions: [
              { text: 'Who owns the launch?', time: first, quote: 'Who owns the launch' },
            ],
          });
          if (!parsed.success) throw new BadOutput(parsed.error.message);
          return { data: parsed.data, callId: null };
        }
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
  analyzeStage({
    db,
    llm,
    // The model is down: only duplicates with the same words can be found.
    embed: async () => {
      throw new Error('no embedding model');
    },
  })(ids, new AbortController().signal, {
    done,
    save: async (key, value) => void ((done as Record<string, unknown>)[key] = value),
  });

test('notes on every chunk, one summary from them, with names and versions', async () => {
  const ids = await meeting();
  const { llm, calls, seen } = fakeLlm();
  const done = {};
  await run(ids, llm, done);

  const maps = calls.filter((c) => c.promptVersion === 'summary-map.v1');
  const reduces = calls.filter((c) => c.task === 'summary');
  expect(maps.length).toBeGreaterThan(1);
  expect(reduces).toHaveLength(1);
  expect(maps[0]!.prompt).toContain('] Priya: Point 0');
  expect(maps[0]!.prompt).toContain('] SPEAKER_01: ');
  // The notes of every chunk reach the final call.
  for (let i = 1; i <= maps.length; i++) expect(reduces[0]!.prompt).toContain(`Part ${i} (`);

  const [saved] = await db.select().from(summaries).where(eq(summaries.meetingId, ids.meetingId));
  expect(saved).toMatchObject({
    promptVersion: 'summary-map.v1+summary-reduce.v2',
    content: { tldr: 'They talked budget.', topics: [{ title: 'Budget', timeMs: 0 }] },
  });
  const [job] = await db
    .select()
    .from(processingJobs)
    .where(eq(processingJobs.meetingId, ids.meetingId));
  expect(job!.progress).toBe(100);

  // Action items: the made-up one is gone, repeats from the overlap are one, owners are mapped.
  const items = await db.select().from(actionItems).where(eq(actionItems.meetingId, ids.meetingId));
  expect(new Set(seen).size).toBeLessThan(seen.length); // the overlap did repeat some
  const shown = items.filter((i) => i.verified);
  expect(shown.map((i) => i.task).filter((t) => t.startsWith('Do thing'))).toHaveLength(
    new Set(seen).size,
  );
  // The made-up one is kept, flagged, so the check's work can be counted.
  expect(items.find((i) => i.task === 'Hire ten people')!.verified).toBe(false);
  // Really said, but refused by the second look.
  expect(items.find((i) => i.task === 'Idle thing')!.verified).toBe(false);
  const [priya, sam] = await db
    .select()
    .from(speakers)
    .where(eq(speakers.meetingId, ids.meetingId))
    .orderBy(asc(speakers.label));
  const byTask = (task: string) => items.find((i) => i.task === task)!;
  expect(byTask('Do thing 0')).toMatchObject({
    ownerSpeakerId: priya!.id,
    ownerName: null,
    dueDate: tomorrow,
    sourceMs: 0,
    evidenceQuote: 'Point 0 is about the budget',
  });
  expect(byTask('Sam thing').ownerSpeakerId).toBe(sam!.id);
  expect(byTask('Zed thing')).toMatchObject({ ownerSpeakerId: null, ownerName: null });

  // Decisions: one per chunk is real; the invented question is flagged; Zed was never named.
  const rows = await db.select().from(decisions).where(eq(decisions.meetingId, ids.meetingId));
  const real = rows.filter((r) => r.verified);
  expect(real).toHaveLength(maps.length);
  expect(real.every((r) => r.kind === 'decision' && r.decidedBy === 'Priya')).toBe(true);
  expect(rows.filter((r) => !r.verified)).toHaveLength(maps.length);
  expect(rows.some((r) => r.kind === 'open_question' && r.verified)).toBe(false);

  // Again, after a crash: every part is finished, so nothing is asked and nothing is added.
  const again = fakeLlm();
  await run(ids, again.llm, done);
  expect(again.calls).toEqual([]);
  expect(
    await db.select().from(summaries).where(eq(summaries.meetingId, ids.meetingId)),
  ).toHaveLength(1);

  // Regenerate one part: a new version of it, the old one kept, the others untouched.
  const once = fakeLlm();
  await run({ ...ids, part: 'actions' }, once.llm);
  expect(new Set(once.calls.map((c) => c.promptVersion))).toEqual(
    new Set(['action-items.v1', 'action-check.v1']),
  );
  const all = await db.select().from(actionItems).where(eq(actionItems.meetingId, ids.meetingId));
  expect(new Set(all.map((i) => i.version))).toEqual(new Set([1, 2]));
  expect(all.filter((i) => i.version === 2)).toHaveLength(items.length);
  const jobs = await db
    .select()
    .from(processingJobs)
    .where(eq(processingJobs.meetingId, ids.meetingId));
  expect(jobs.map((j) => [j.stage, j.status, j.version]).sort()).toEqual([
    ['actions', 'completed', 2],
    ['analyze', 'active', null],
    ['decisions', 'completed', 1],
    ['summary', 'completed', 1],
  ]);
  expect(jobs.find((j) => j.stage === 'analyze')!.progress).toBe(100);
});

test('one part failing leaves the others saved and the job done', async () => {
  const ids = await meeting(20);
  const { llm } = fakeLlm();
  const broken = {
    generateStructured: (task: string, call: { promptVersion: string }) => {
      if (call.promptVersion === 'decisions.v1') throw new BadOutput('the model rambled');
      return (llm as { generateStructured: (...a: unknown[]) => unknown }).generateStructured(
        task,
        call,
      );
    },
  };
  await run(ids, broken as never);
  const jobs = await db
    .select()
    .from(processingJobs)
    .where(eq(processingJobs.meetingId, ids.meetingId));
  expect(jobs.map((j) => [j.stage, j.status, j.error]).sort()).toEqual([
    ['actions', 'completed', null],
    ['analyze', 'active', null],
    ['decisions', 'failed', 'the model rambled'],
    ['summary', 'completed', null],
  ]);
  expect(
    await db.select().from(summaries).where(eq(summaries.meetingId, ids.meetingId)),
  ).toHaveLength(1);

  // Retrying just that part, with a working model, fills it in.
  await run({ ...ids, part: 'decisions' }, fakeLlm().llm);
  const [decided] = await db
    .select()
    .from(processingJobs)
    .where(and(eq(processingJobs.meetingId, ids.meetingId), eq(processingJobs.stage, 'decisions')));
  expect(decided).toMatchObject({ status: 'completed', version: 1, error: null });
});

test('a time the transcript cannot contain fails that part with the reason', async () => {
  const ids = await meeting(20);
  await run(ids, fakeLlm({ wrongTime: true }).llm);
  expect(await db.select().from(summaries).where(eq(summaries.meetingId, ids.meetingId))).toEqual(
    [],
  );
  const [job] = await db
    .select()
    .from(processingJobs)
    .where(and(eq(processingJobs.meetingId, ids.meetingId), eq(processingJobs.stage, 'summary')));
  expect(job!.status).toBe('failed');
});

test('a recording without speech is saved as such, without asking the model', async () => {
  const ids = await meeting(0);
  const { llm, calls } = fakeLlm();
  await run(ids, llm);
  expect(calls).toEqual([]);
  const [saved] = await db.select().from(summaries).where(eq(summaries.meetingId, ids.meetingId));
  expect(saved!.content.tldr).toContain('No speech');
});
