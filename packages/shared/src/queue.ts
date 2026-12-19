import type { FlowJob, JobsOptions } from 'bullmq';

/** Processing stages in the order they run; each has its own queue of the same name. */
export const STAGES = ['media', 'transcribe', 'analyze', 'embed'] as const;
export type Stage = (typeof STAGES)[number];
/** What `analyze` produces. Each is saved on its own, as a new version each time it runs. */
export const PARTS = ['summary', 'actions', 'decisions'] as const;
export type Part = (typeof PARTS)[number];
/**
 * With `part`, an `analyze` job runs just that part again. With `reindex`, an `embed` job
 * only refreshes what search looks through.
 */
export type StageData = { meetingId: string; workspaceId: string; part?: Part; reindex?: true };

/** Redis channel. The message is the id of a meeting whose progress changed. */
export const PROGRESS_CHANNEL = 'meeting-progress';

const JOB_OPTIONS: JobsOptions = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5_000 },
  removeOnComplete: { age: 7 * 24 * 3600, count: 1000 },
  // Failed jobs stay in each queue's failed list so they can be inspected and retried.
  removeOnFail: { count: 5000 },
};

/** A job that runs one analysis part again, as a new version. Each click is a new job. */
export const partJob = (data: StageData & { part: Part }, overrides: JobsOptions = {}) => ({
  name: 'analyze',
  data,
  opts: {
    ...JOB_OPTIONS,
    ...overrides,
    jobId: `${data.meetingId}-${data.part}-${Date.now()}`,
  },
});

/** A job that indexes a meeting again after a person corrected it. */
export const reindexJob = ({ meetingId, workspaceId }: StageData) => ({
  name: 'embed',
  data: { meetingId, workspaceId, reindex: true } satisfies StageData,
  opts: { ...JOB_OPTIONS, jobId: `${meetingId}-reindex-${Date.now()}` },
});

/**
 * One meeting as a BullMQ flow. Children run before their parent, so the first stage is
 * the deepest child. Job ids are fixed, so adding the same meeting twice does nothing.
 * If a stage fails for good, later ones wait; retrying it (Bull Board) resumes the flow.
 */
export function meetingFlow(data: StageData, overrides: JobsOptions = {}): FlowJob {
  const job = (stage: Stage) => ({
    name: stage,
    queueName: stage,
    data,
    opts: { ...JOB_OPTIONS, ...overrides, jobId: `${data.meetingId}-${stage}` },
  });
  const [first, ...rest] = STAGES;
  return rest.reduce<FlowJob>(
    (child, stage) => ({ ...job(stage), children: [child] }) as FlowJob,
    job(first),
  );
}
