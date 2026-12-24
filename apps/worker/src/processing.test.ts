import { and, createDb, eq, meetings, processingJobs, workspaces } from '@meetmind/db';
import { meetingFlow, STAGES, type Stage } from '@meetmind/shared/queue';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { FlowProducer, Queue, UnrecoverableError } from 'bullmq';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { GenericContainer, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { type Handler, RateLimited, reasonFor, startWorkers } from './processing.js';
import { sweepLost } from './sweep.js';

const containers: StartedTestContainer[] = [];
let db: ReturnType<typeof createDb>;
let flows: FlowProducer;
let running: ReturnType<typeof startWorkers>;
let workspaceId: string;
let connection: { url: string; maxRetriesPerRequest: null };

const ran: Stage[] = [];
const statuses: string[] = []; // the meeting's status as each stage starts
let broken: Stage | undefined;
let hung: Stage | undefined;
let limitedOnce = false;
const resumedWith: unknown[] = [];

beforeAll(async () => {
  const [pg, redis] = await Promise.all([
    new PostgreSqlContainer('pgvector/pgvector:1.0.0-pg18').start(),
    new GenericContainer('redis:8-alpine').withExposedPorts(6379).start(),
  ]);
  containers.push(pg, redis);
  db = createDb(pg.getConnectionUri());
  await migrate(db, {
    migrationsFolder: new URL('../../../packages/db/migrations', import.meta.url).pathname,
  });
  const [workspace] = await db.insert(workspaces).values({ name: 'Test' }).returning();
  workspaceId = workspace!.id;

  connection = {
    url: `redis://${redis.getHost()}:${redis.getMappedPort(6379)}`,
    maxRetriesPerRequest: null,
  };
  flows = new FlowProducer({ connection });
  const handler =
    (stage: Stage): Handler =>
    async ({ meetingId, part }, _signal, checkpoint) => {
      ran.push(stage);
      const [m] = await db.select().from(meetings).where(eq(meetings.id, meetingId));
      if (!part) statuses.push(m!.status);
      if (limitedOnce && stage === 'transcribe') {
        if (!checkpoint.done.first) {
          await checkpoint.save('first', 'kept');
          throw new RateLimited(1500);
        }
        resumedWith.push(checkpoint.done.first);
      }
      if (broken === stage) throw new Error(`${stage} broke`);
      if (hung === stage) await new Promise(() => {});
    };
  running = startWorkers({
    connection,
    db,
    handlers: Object.fromEntries(STAGES.map((s) => [s, handler(s)])) as Record<Stage, Handler>,
    timeouts: { media: 1000 },
    limiters: { transcribe: { max: 100, duration: 1000 } },
  });
}, 180_000);

afterAll(async () => {
  await running?.close();
  await flows?.close();
  await db?.$client.end();
  await Promise.all(containers.map((c) => c.stop().catch(() => {})));
});

/** Runs a new meeting through the queues until it is ready or failed. */
async function run() {
  ran.length = 0;
  statuses.length = 0;
  const [meeting] = await db.insert(meetings).values({ workspaceId, title: 't' }).returning();
  const meetingId = meeting!.id;
  await db
    .insert(processingJobs)
    .values(STAGES.map((stage) => ({ workspaceId, meetingId, stage, status: 'waiting' })));
  const flow = meetingFlow({ meetingId, workspaceId }, { backoff: { type: 'fixed', delay: 200 } });
  await flows.add(flow);
  await flows.add(flow); // a repeated call must not run anything twice

  const status = await vi.waitFor(
    async () => {
      const [m] = await db.select().from(meetings).where(eq(meetings.id, meetingId));
      expect(['ready', 'failed']).toContain(m!.status);
      return m!.status;
    },
    { timeout: 20_000, interval: 100 },
  );
  await new Promise((done) => setTimeout(done, 500)); // anything still moving would show up
  const rows = await db
    .select()
    .from(processingJobs)
    .where(eq(processingJobs.meetingId, meetingId));
  const stages = STAGES.map((s) => {
    const row = rows.find((r) => r.stage === s)!;
    return [row.status, row.attempts, row.error];
  });
  return { meetingId, status, stages };
}

test('a meeting flows through every stage in order', async () => {
  expect(await run()).toMatchObject({
    status: 'ready',
    stages: Array(4).fill(['completed', 1, null]),
  });
  expect(ran).toEqual(STAGES);
  expect(statuses).toEqual(['processing', 'processing', 'analyzing', 'analyzing']);
}, 30_000);

test('a job for one analysis part leaves the meeting and the analyze stage alone', async () => {
  const { meetingId } = await (async () => {
    const [m] = await db.select().from(meetings).where(eq(meetings.status, 'ready')).limit(1);
    return { meetingId: m!.id };
  })();
  const before = await db
    .select()
    .from(processingJobs)
    .where(eq(processingJobs.meetingId, meetingId));
  const queue = new Queue('analyze', { connection });
  ran.length = 0;
  await queue.add(
    'analyze',
    { meetingId, workspaceId, part: 'actions' },
    { jobId: `${meetingId}-actions-1` },
  );
  await vi.waitFor(() => expect(ran).toEqual(['analyze']), { timeout: 10_000, interval: 100 });
  await new Promise((done) => setTimeout(done, 300));
  await queue.close();
  const after = await db
    .select()
    .from(processingJobs)
    .where(eq(processingJobs.meetingId, meetingId));
  expect(after).toEqual(before);
  const [m] = await db.select().from(meetings).where(eq(meetings.id, meetingId));
  expect(m!.status).toBe('ready');
}, 30_000);

test('a part whose job fails for good is marked failed, so that it can be run again', async () => {
  const [m] = await db.select().from(meetings).where(eq(meetings.status, 'ready')).limit(1);
  const ids = { meetingId: m!.id, workspaceId };
  // As a timeout or a crash leaves it.
  await db.insert(processingJobs).values({ ...ids, stage: 'actions', status: 'active' });
  const queue = new Queue('analyze', { connection });
  broken = 'analyze';
  await queue.add('analyze', { ...ids, part: 'actions' }, { jobId: `${m!.id}-actions-2` });
  const row = and(eq(processingJobs.meetingId, m!.id), eq(processingJobs.stage, 'actions'));
  await vi.waitFor(
    async () => {
      const [part] = await db.select().from(processingJobs).where(row);
      expect(part!.status).toBe('failed');
    },
    { timeout: 10_000, interval: 100 },
  );
  broken = undefined;
  await queue.close();
  const [after] = await db.select().from(meetings).where(eq(meetings.id, m!.id));
  expect(after!.status).toBe('ready');
  await db.delete(processingJobs).where(row);
}, 30_000);

test('a failing stage is tried three times, then the meeting fails', async () => {
  broken = 'transcribe';
  expect(await run()).toMatchObject({
    status: 'failed',
    stages: [
      ['completed', 1, null],
      ['failed', 3, 'The transcribe step failed. It is usually temporary, so try again.'],
      ['waiting', 0, null],
      ['waiting', 0, null],
    ],
  });
  expect(ran).toEqual(['media', 'transcribe', 'transcribe', 'transcribe']);
  broken = undefined;

  // What "Retry" in Bull Board does: the flow picks up where it stopped.
  const [failed] = await db
    .select()
    .from(processingJobs)
    .where(and(eq(processingJobs.stage, 'transcribe'), eq(processingJobs.status, 'failed')));
  const queue = new Queue('transcribe', { connection });
  await (await queue.getJob(`${failed!.meetingId}-transcribe`))!.retry();
  await queue.close();
  await vi.waitFor(
    async () => {
      const [m] = await db.select().from(meetings).where(eq(meetings.id, failed!.meetingId));
      expect(m!.status).toBe('ready');
    },
    { timeout: 20_000, interval: 100 },
  );
  expect(ran.slice(-3)).toEqual(['transcribe', 'analyze', 'embed']);
}, 30_000);

test('a rate limited stage waits, costs no attempt and keeps its progress', async () => {
  limitedOnce = true;
  const started = Date.now();
  expect(await run()).toMatchObject({
    status: 'ready',
    stages: Array(4).fill(['completed', 1, null]),
  });
  expect(Date.now() - started).toBeGreaterThanOrEqual(1500);
  expect(ran).toEqual(['media', 'transcribe', 'transcribe', 'analyze', 'embed']);
  expect(resumedWith).toEqual(['kept']);
  limitedOnce = false;
}, 30_000);

test('a stage that hangs is timed out', async () => {
  hung = 'media';
  const { status, stages } = await run();
  expect(status).toBe('failed');
  expect(stages[0]).toEqual(['failed', 3, 'The media step took too long and was stopped.']);
  hung = undefined;
}, 30_000);

test('a failing re-index job leaves the meeting ready', async () => {
  const { meetingId } = await run();
  const queue = new Queue('embed', { connection });
  broken = 'embed';
  const job = await queue.add('embed', { meetingId, workspaceId, reindex: true });
  await vi.waitFor(async () => expect(await job.getState()).toBe('failed'), { timeout: 20_000 });
  broken = undefined;
  const [meeting] = await db.select().from(meetings).where(eq(meetings.id, meetingId));
  expect(meeting!.status).toBe('ready');
  await queue.close();
});

test('a failure is explained in words for a person, without raw error texts', () => {
  expect(reasonFor('media', new UnrecoverableError('The file has no audio'))).toBe(
    'The file has no audio',
  );
  expect(reasonFor('transcribe', new Error('transcribe timed out'))).toMatch(/took too long/);
  expect(reasonFor('analyze', new Error('job stalled more than allowable limit'))).toMatch(
    /worker stopped/,
  );
  const raw = 'connect ECONNREFUSED 10.0.0.7:8333 key=SECRET';
  expect(reasonFor('embed', new Error(raw))).toBe(
    'The embed step failed. It is usually temporary, so try again.',
  );
});

test('a meeting that Redis lost the jobs of is started over, one that still has them is not', async () => {
  const lost = async () => {
    const [m] = await db
      .insert(meetings)
      .values({ workspaceId, title: 'lost', status: 'processing' })
      .returning();
    await db
      .insert(processingJobs)
      .values(STAGES.map((stage) => ({ workspaceId, meetingId: m!.id, stage, status: 'waiting' })));
    return m!.id;
  };
  const sweeper = sweepLost({ db, connection, everyMs: 0 });
  try {
    // A job that is only delayed will still run, so the meeting is left alone.
    const waiting = await lost();
    await flows.add(meetingFlow({ meetingId: waiting, workspaceId }, { delay: 60_000 }));
    // Its jobs are gone, as after FLUSHALL.
    const gone = await lost();
    expect(await sweeper.once()).toEqual([gone]);
    await vi.waitFor(
      async () => {
        const [m] = await db.select().from(meetings).where(eq(meetings.id, gone));
        expect(m!.status).toBe('ready');
      },
      { timeout: 20_000, interval: 100 },
    );
    // Nothing is left to start over, so a second sweep finds nothing.
    expect(await sweeper.once()).toEqual([]);
  } finally {
    await sweeper.close();
  }
}, 40_000);
