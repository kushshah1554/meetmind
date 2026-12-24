import { and, createDb, eq, inArray, meetings, processingJobs } from '@meetmind/db';
import type { MeetingStatus } from '@meetmind/shared';
import { STAGES, type Stage, type StageData } from '@meetmind/shared/queue';
import { type ConnectionOptions, type Job, UnrecoverableError, Worker } from 'bullmq';
import { jobFailures, jobSeconds, traced } from './telemetry.js';

/** Partial results kept on the job, so that running it again can skip finished work. */
export type Checkpoint = {
  done: Record<string, unknown>;
  save(key: string, value: unknown): Promise<void>;
};
/** Does a stage's work. It must stop when `signal` aborts, which happens on timeout. */
export type Handler = (
  data: StageData,
  signal: AbortSignal,
  checkpoint: Checkpoint,
) => Promise<void>;

/** Throw this to run the job again later without counting a failed attempt. */
export class RateLimited extends Error {
  constructor(readonly retryAfterMs: number) {
    super(`Rate limited, trying again in ${Math.ceil(retryAfterMs / 1000)}s`);
  }
}

/** The meeting's status while each stage runs. */
const RUNNING: Record<Stage, MeetingStatus> = {
  media: 'processing',
  transcribe: 'processing',
  analyze: 'analyzing',
  embed: 'analyzing',
};
const ACTIVE: MeetingStatus[] = ['uploading', 'queued', 'processing', 'transcribed', 'analyzing'];

const MINUTE = 60_000;
const TIMEOUT_MS: Record<Stage, number> = {
  media: 30 * MINUTE,
  transcribe: 180 * MINUTE, // 4 hours of audio takes about 1 on a CPU with `base`
  analyze: 90 * MINUTE, // a local model needs a few minutes per chunk, twice
  embed: 15 * MINUTE,
};

/**
 * What a person is told when a stage fails. Raw errors can name hosts and keys, so only our
 * own messages (UnrecoverableError) pass through; Bull Board and the log keep the rest.
 */
export function reasonFor(stage: Stage, error: Error) {
  if (error instanceof UnrecoverableError) return error.message;
  if (/timed out/.test(error.message)) return `The ${stage} step took too long and was stopped.`;
  if (/stalled/.test(error.message)) return `The worker stopped while running the ${stage} step.`;
  return `The ${stage} step failed. It is usually temporary, so try again.`;
}

export function startWorkers(options: {
  connection: ConnectionOptions;
  db: ReturnType<typeof createDb>;
  handlers: Record<Stage, Handler>;
  timeouts?: Partial<Record<Stage, number>>;
  /** Most jobs a stage may start per `duration` ms. A stage needs one to throw RateLimited. */
  limiters?: Partial<Record<Stage, { max: number; duration: number }>>;
  /** Told after a meeting's progress is written. It must not throw. */
  notify?: (meetingId: string) => void;
}) {
  const { connection, db, handlers, notify } = options;
  const timeouts = { ...TIMEOUT_MS, ...options.timeouts };

  const setStage = async (
    stage: Stage,
    { meetingId, workspaceId }: StageData,
    values: { status: string; attempts: number; error: string | null },
  ) => {
    await db
      .update(processingJobs)
      .set(values)
      .where(
        and(
          eq(processingJobs.meetingId, meetingId),
          eq(processingJobs.workspaceId, workspaceId),
          eq(processingJobs.stage, stage),
        ),
      );
    notify?.(meetingId);
  };

  const setMeeting = async (
    { meetingId, workspaceId }: StageData,
    status: MeetingStatus,
    from: MeetingStatus[],
  ) => {
    await db
      .update(meetings)
      .set({ status })
      .where(
        and(
          eq(meetings.id, meetingId),
          eq(meetings.workspaceId, workspaceId),
          inArray(meetings.status, from),
        ),
      );
    notify?.(meetingId);
  };

  // Status writes made from events, which BullMQ does not wait for; close() does.
  const pending = new Set<Promise<unknown>>();

  const workers = STAGES.map((stage) => {
    const limiter = options.limiters?.[stage];
    const worker = new Worker<StageData & { done?: Record<string, unknown> }>(
      stage,
      async (job) => {
        // A job for one analysis part, or to index again, is not a step of the pipeline:
        // the meeting is already usable.
        const track = !job.data.part && !job.data.reindex;
        if (track) {
          await setStage(stage, job.data, {
            status: 'active',
            attempts: job.attemptsMade + 1,
            error: null,
          });
          // 'failed' is included so that a retry from Bull Board revives the meeting.
          await setMeeting(job.data, RUNNING[stage], [...ACTIVE, 'failed']);
        }

        const signal = AbortSignal.timeout(timeouts[stage]);
        const timedOut = new Promise<never>((_, reject) => {
          signal.addEventListener('abort', () => reject(new Error(`${stage} timed out`)));
        });
        const done = { ...job.data.done };
        const checkpoint: Checkpoint = {
          done,
          async save(key, value) {
            done[key] = value;
            await job.updateData({ ...job.data, done });
          },
        };
        const started = performance.now();
        let outcome = 'ok';
        try {
          await traced(
            job.data.meetingId,
            `stage ${stage}`,
            { stage, attempt: job.attemptsMade + 1, ...(job.data.part && { part: job.data.part }) },
            () => Promise.race([handlers[stage](job.data, signal, checkpoint), timedOut]),
          );
        } catch (error) {
          outcome = error instanceof RateLimited ? 'rate_limited' : 'error';
          if (!(error instanceof RateLimited)) throw error;
          console.warn(`worker: ${job.id}: ${error.message}`);
          if (track) {
            await setStage(stage, job.data, {
              status: 'waiting',
              attempts: job.attemptsMade,
              error: error.message,
            });
          }
          // Holds back the whole queue: the limit belongs to the account, not to this job.
          await worker.rateLimit(error.retryAfterMs);
          throw Worker.RateLimitError();
        } finally {
          jobSeconds.observe({ stage, outcome }, (performance.now() - started) / 1000);
        }

        if (!track) return;
        await setStage(stage, job.data, {
          status: 'completed',
          attempts: job.attemptsMade + 1,
          error: null,
        });
        if (stage === 'transcribe') await setMeeting(job.data, 'transcribed', ['processing']);
        if (stage === STAGES.at(-1)) await setMeeting(job.data, 'ready', ACTIVE);
      },
      { connection, ...(limiter && { limiter }) },
    );

    // An event rather than a catch block: it also covers jobs that stalled once too often.
    worker.on('failed', (job: Job<StageData> | undefined, error) => {
      if (!job) return;
      jobFailures.inc({ stage, final: String(job.finishedOn !== undefined) });
      const final = job.finishedOn !== undefined;
      if (job.data.part || job.data.reindex) {
        // Left at 'active' by a timeout or a crash, the part could never be run again.
        if (!final || !job.data.part) return;
        const write = db
          .update(processingJobs)
          .set({ status: 'failed', error: error.message.slice(0, 1000) })
          .where(
            and(
              eq(processingJobs.meetingId, job.data.meetingId),
              eq(processingJobs.workspaceId, job.data.workspaceId),
              eq(processingJobs.stage, job.data.part),
            ),
          )
          .then(() => notify?.(job.data.meetingId))
          .catch((err) => console.error(`worker: could not record failure of ${job.id}`, err))
          .finally(() => pending.delete(write));
        pending.add(write);
        return;
      }
      console.error(`worker: ${job.id} failed${final ? '' : ', will retry'}: ${error.message}`);
      const write = (async () => {
        await setStage(stage, job.data, {
          status: final ? 'failed' : 'waiting',
          attempts: job.attemptsMade,
          error: reasonFor(stage, error),
        });
        if (final) await setMeeting(job.data, 'failed', ACTIVE);
      })()
        .catch((err) => console.error(`worker: could not record failure of ${job.id}`, err))
        .finally(() => pending.delete(write));
      pending.add(write);
    });
    worker.on('error', (err) => console.error(`worker: ${stage}`, err.message));
    return worker;
  });

  return {
    /** Stops taking jobs and waits for the ones in progress. */
    async close() {
      await Promise.all(workers.map((w) => w.close()));
      await Promise.all(pending);
    },
  };
}
