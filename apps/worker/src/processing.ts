import { and, createDb, eq, inArray, meetings, processingJobs } from '@meetmind/db';
import type { MeetingStatus } from '@meetmind/shared';
import { STAGES, type Stage, type StageData } from '@meetmind/shared/queue';
import { type ConnectionOptions, type Job, Worker } from 'bullmq';

/** Does a stage's work. It must stop when `signal` aborts, which happens on timeout. */
export type Handler = (data: StageData, signal: AbortSignal) => Promise<void>;

const MINUTE = 60_000;
const TIMEOUT_MS: Record<Stage, number> = {
  media: 30 * MINUTE,
  transcribe: 180 * MINUTE, // 4 hours of audio takes about 1 on a CPU with `base`
  analyze: 15 * MINUTE,
  embed: 15 * MINUTE,
};

export function startWorkers(options: {
  connection: ConnectionOptions;
  db: ReturnType<typeof createDb>;
  handlers: Record<Stage, Handler>;
  timeouts?: Partial<Record<Stage, number>>;
}) {
  const { connection, db, handlers } = options;
  const timeouts = { ...TIMEOUT_MS, ...options.timeouts };

  const setStage = (
    stage: Stage,
    { meetingId, workspaceId }: StageData,
    values: { status: string; attempts: number; error: string | null },
  ) =>
    db
      .update(processingJobs)
      .set(values)
      .where(
        and(
          eq(processingJobs.meetingId, meetingId),
          eq(processingJobs.workspaceId, workspaceId),
          eq(processingJobs.stage, stage),
        ),
      );

  const setMeeting = (
    { meetingId, workspaceId }: StageData,
    status: MeetingStatus,
    from: MeetingStatus[],
  ) =>
    db
      .update(meetings)
      .set({ status })
      .where(
        and(
          eq(meetings.id, meetingId),
          eq(meetings.workspaceId, workspaceId),
          inArray(meetings.status, from),
        ),
      );

  // Status writes made from events, which BullMQ does not wait for; close() does.
  const pending = new Set<Promise<unknown>>();

  const workers = STAGES.map((stage) => {
    const worker = new Worker<StageData>(
      stage,
      async (job) => {
        await setStage(stage, job.data, {
          status: 'active',
          attempts: job.attemptsMade + 1,
          error: null,
        });
        // 'failed' is included so that a retry from Bull Board revives the meeting.
        await setMeeting(job.data, 'processing', ['uploading', 'queued', 'processing', 'failed']);

        const signal = AbortSignal.timeout(timeouts[stage]);
        const timedOut = new Promise<never>((_, reject) => {
          signal.addEventListener('abort', () => reject(new Error(`${stage} timed out`)));
        });
        await Promise.race([handlers[stage](job.data, signal), timedOut]);

        await setStage(stage, job.data, {
          status: 'completed',
          attempts: job.attemptsMade + 1,
          error: null,
        });
        if (stage === STAGES.at(-1)) await setMeeting(job.data, 'ready', ['processing']);
      },
      { connection },
    );

    // An event rather than a catch block: it also covers jobs that stalled once too often.
    worker.on('failed', (job: Job<StageData> | undefined, error) => {
      if (!job) return;
      const final = job.finishedOn !== undefined;
      const write = (async () => {
        await setStage(stage, job.data, {
          status: final ? 'failed' : 'waiting',
          attempts: job.attemptsMade,
          error: error.message.slice(0, 1000),
        });
        if (final) await setMeeting(job.data, 'failed', ['queued', 'processing']);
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
