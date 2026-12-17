import { setTimeout as sleep } from 'node:timers/promises';
import { createDb } from '@meetmind/db';
import { loadEnv } from '@meetmind/shared/env';
import { STAGES, type Stage } from '@meetmind/shared/queue';
import { type Handler, startWorkers } from './processing.js';

const env = loadEnv();
const db = createDb(env.DATABASE_URL);
db.$client.on('error', (err) => console.error('worker: database', err.message));

// Dummy stages until the real ones arrive (media: Day 10, transcribe: Day 11, ...).
const dummy =
  (stage: Stage): Handler =>
  async ({ meetingId }, signal) => {
    await sleep(2_000, undefined, { signal });
    if (process.env.WORKER_FAIL_STAGE === stage) throw new Error(`forced failure in ${stage}`);
    console.log(`worker: ${stage} done for ${meetingId}`);
  };

const workers = startWorkers({
  // BullMQ requires workers to wait for Redis rather than give up.
  connection: { url: env.REDIS_URL, maxRetriesPerRequest: null },
  db,
  handlers: Object.fromEntries(STAGES.map((s) => [s, dummy(s)])) as Record<Stage, Handler>,
});
console.log(`worker: listening on ${STAGES.join(', ')}`);

// Longer than this and BullMQ's stalled check hands the job to another worker.
const SHUTDOWN_MS = 25_000;
let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (stopping) return; // pnpm and the terminal can both deliver the signal
    stopping = true;
    console.log(`worker: ${signal}, finishing current jobs`);
    setTimeout(() => process.exit(1), SHUTDOWN_MS).unref();
    void workers
      .close()
      .then(() => db.$client.end())
      .then(() => process.exit(0));
  });
}
