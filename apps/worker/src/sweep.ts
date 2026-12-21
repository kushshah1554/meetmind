import { createDb, inArray, meetings } from '@meetmind/db';
import { meetingFlow, STAGES } from '@meetmind/shared/queue';
import { type ConnectionOptions, FlowProducer, Queue } from 'bullmq';

/** States in which a job is still going to run, or can be retried from Bull Board. */
const LIVE = new Set(['active', 'waiting', 'delayed', 'prioritized', 'waiting-children', 'failed']);
const UNFINISHED = ['queued', 'processing', 'transcribed', 'analyzing'] as const;

/**
 * Finds meetings that are unfinished but have no job anywhere in Redis, which is what is left
 * when Redis loses its data, and starts them over. Without this they stay "processing" forever.
 * shortcut: two workers can both start one over, which the fixed job ids make harmless; add a
 * lock if that ever shows in the logs.
 */
export function sweepLost(options: {
  db: ReturnType<typeof createDb>;
  connection: ConnectionOptions;
  /** Zero to run once, when the worker starts, and never again. */
  everyMs: number;
}) {
  const { db, connection } = options;
  const queues = STAGES.map((stage) => new Queue(stage, { connection }));
  const flows = new FlowProducer({ connection });

  const once = async () => {
    const unfinished = await db
      .select({ meetingId: meetings.id, workspaceId: meetings.workspaceId })
      .from(meetings)
      .where(inArray(meetings.status, [...UNFINISHED]));
    const started: string[] = [];
    for (const data of unfinished) {
      const jobs = await Promise.all(
        queues.map((q) => q.getJob(`${data.meetingId}-${q.name}`).then((job) => job ?? undefined)),
      );
      const states = await Promise.all(jobs.map((job) => job?.getState()));
      if (states.some((state) => state && LIVE.has(state))) continue;
      // What is left of an earlier run would make adding the flow again do nothing.
      await Promise.all(jobs.map((job) => job?.remove()));
      await flows.add(meetingFlow(data));
      started.push(data.meetingId);
      console.warn(`worker: ${data.meetingId} had no job left in the queue, started it over`);
    }
    return started;
  };

  const safely = () => once().catch((err) => console.error('worker: sweep failed', err.message));
  const timer = options.everyMs ? setInterval(safely, options.everyMs) : undefined;
  return {
    once,
    start: safely,
    async close() {
      clearInterval(timer);
      await Promise.all([flows, ...queues].map((q) => q.close()));
    },
  };
}
