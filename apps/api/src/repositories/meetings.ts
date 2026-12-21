import {
  actionItems,
  and,
  asc,
  decisions,
  notInArray,
  desc,
  eq,
  inArray,
  mediaFiles,
  meetings,
  processingJobs,
  qaMessages,
  qaThreads,
  speakers,
  sql,
  summaries,
  transcriptSegments,
  type createDb,
} from '@meetmind/db';
import { forWorkspace } from './scope.js';
import type { editActionItemSchema, MeetingStatus } from '@meetmind/shared';
import type { z } from 'zod';
import { SAMPLE } from '../services/sample.js';
import { PARTS, type Part, STAGES, type Stage, type StageData } from '@meetmind/shared/queue';

type NewUpload = {
  meetingId: string;
  workspaceId: string;
  createdBy: string;
  title: string;
  storageKey: string;
  mime: string;
  size: number;
  uploadId: string | null;
};

type ItemIds = { meetingId: string; itemId: string; workspaceId: string };
const itemOf = (ids: ItemIds) =>
  forWorkspace(ids.workspaceId)(
    actionItems,
    eq(actionItems.id, ids.itemId),
    eq(actionItems.meetingId, ids.meetingId),
  );

export const meetingRepository = (db: ReturnType<typeof createDb>) => ({
  // shortcut: newest 100, no pagination; add a cursor when a workspace can have more.
  list: (workspaceId: string) =>
    db
      .select({ meeting: meetings, transcriptionProvider: processingJobs.provider })
      .from(meetings)
      .leftJoin(
        processingJobs,
        and(eq(processingJobs.meetingId, meetings.id), eq(processingJobs.stage, 'transcribe')),
      )
      .where(forWorkspace(workspaceId)(meetings))
      .orderBy(desc(meetings.createdAt))
      .limit(100),

  /**
   * The action items of every meeting, open before done and earliest due first, so that what
   * is overdue leads. `owners` keeps only those assigned to one of these names, lower case.
   */
  trackedItems(workspaceId: string, status: 'open' | 'done' | 'all', owners?: string[]) {
    const owner = sql<
      string | null
    >`coalesce(${speakers.displayName}, ${speakers.label}, ${actionItems.ownerName})`;
    return (
      db
        .select({
          id: actionItems.id,
          meetingId: actionItems.meetingId,
          meetingTitle: meetings.title,
          task: actionItems.task,
          owner,
          dueDate: actionItems.dueDate,
          priority: actionItems.priority,
          status: actionItems.status,
          timeMs: actionItems.sourceMs,
          quote: actionItems.evidenceQuote,
        })
        .from(actionItems)
        .innerJoin(meetings, eq(meetings.id, actionItems.meetingId))
        .leftJoin(speakers, eq(speakers.id, actionItems.ownerSpeakerId))
        // As on the meeting page: only the version of the items that was last saved.
        .leftJoin(
          processingJobs,
          and(
            eq(processingJobs.meetingId, actionItems.meetingId),
            eq(processingJobs.stage, 'actions'),
          ),
        )
        .where(
          forWorkspace(workspaceId)(
            actionItems,
            eq(actionItems.verified, true),
            sql`${actionItems.version} = coalesce(${processingJobs.version}, 1)`,
            status === 'all' ? undefined : eq(actionItems.status, status),
            owners ? inArray(sql`lower(${owner})`, owners) : undefined,
          ),
        )
        .orderBy(
          asc(actionItems.status),
          sql`${actionItems.dueDate} asc nulls last`,
          desc(meetings.createdAt),
          actionItems.id,
        )
        // shortcut: first 500, no pagination; add a cursor when a workspace can have more.
        .limit(500)
    );
  },

  /** Adds the sample meeting, ready to read, with nothing to process. */
  createSample: (workspaceId: string, createdBy: string) =>
    db.transaction(async (tx) => {
      const [meeting] = await tx
        .insert(meetings)
        .values({
          workspaceId,
          createdBy,
          title: SAMPLE.title,
          status: 'ready',
          durationMs: SAMPLE.durationMs,
        })
        .returning({ id: meetings.id });
      const ids = { workspaceId, meetingId: meeting!.id };
      const people = await tx
        .insert(speakers)
        .values(
          SAMPLE.speakers.map((displayName, i) => ({
            ...ids,
            label: `SPEAKER_0${i}`,
            displayName,
          })),
        )
        .returning();
      // Returned in the order given.
      const who = (i: number) => people[i]!.id;
      await tx.insert(transcriptSegments).values(
        SAMPLE.segments.map(([speaker, startMs, endMs, text]) => ({
          ...ids,
          speakerId: who(speaker),
          startMs,
          endMs,
          text,
        })),
      );
      await tx
        .insert(summaries)
        .values({ ...ids, promptVersion: 'sample', content: SAMPLE.summary });
      await tx.insert(actionItems).values(
        SAMPLE.actions.map((a) => ({
          ...ids,
          task: a.task,
          ownerSpeakerId: who(a.speaker),
          dueDate: new Date(Date.now() + a.days * 86_400_000).toISOString().slice(0, 10),
          sourceMs: a.ms,
          evidenceQuote: a.quote,
          verified: true,
        })),
      );
      await tx.insert(decisions).values(
        SAMPLE.decisions.map((d) => ({
          ...ids,
          kind: d.kind,
          text: d.text,
          decidedBy: d.by,
          sourceMs: d.ms,
          evidenceQuote: d.quote,
          verified: true,
        })),
      );
      return meeting!.id;
    }),

  createUpload: ({ meetingId: id, workspaceId, createdBy, title, ...file }: NewUpload) =>
    db.transaction(async (tx) => {
      await tx.insert(meetings).values({ id, workspaceId, createdBy, title });
      await tx.insert(mediaFiles).values({ ...file, workspaceId, meetingId: id, kind: 'raw' });
    }),

  async transcript(meetingId: string, workspaceId: string) {
    const mine = forWorkspace(workspaceId);
    const [meeting] = await db
      .select()
      .from(meetings)
      .where(forWorkspace(workspaceId)(meetings, eq(meetings.id, meetingId)));
    if (!meeting) return;
    const [segments, known, jobs, summaries_, items, found] = await Promise.all([
      db
        .select()
        .from(transcriptSegments)
        .where(mine(transcriptSegments, eq(transcriptSegments.meetingId, meetingId)))
        .orderBy(asc(transcriptSegments.startMs)),
      db
        .select()
        .from(speakers)
        .where(mine(speakers, eq(speakers.meetingId, meetingId)))
        .orderBy(asc(speakers.label)),
      db
        .select()
        .from(processingJobs)
        .where(mine(processingJobs, eq(processingJobs.meetingId, meetingId))),
      db
        .select()
        .from(summaries)
        .where(mine(summaries, eq(summaries.meetingId, meetingId))),
      db
        .select()
        .from(actionItems)
        // Items the grounding check could not back up are kept for counting, never shown.
        .where(
          mine(actionItems, eq(actionItems.meetingId, meetingId), eq(actionItems.verified, true)),
        )
        .orderBy(asc(actionItems.sourceMs)),
      db
        .select()
        .from(decisions)
        .where(mine(decisions, eq(decisions.meetingId, meetingId), eq(decisions.verified, true)))
        .orderBy(asc(decisions.sourceMs)),
    ]);
    // A speaker left over from an earlier run has no lines and is not shown.
    const heard = new Set(segments.map((s) => s.speakerId));
    const shown = (part: Part) => jobs.find((j) => j.stage === part)?.version ?? 1;
    return {
      title: meeting.title,
      status: meeting.status,
      // The version each part last saved is the one shown; older ones stay in the database.
      summary: summaries_.find((s) => s.version === shown('summary'))?.content ?? null,
      parts: PARTS.map((part) => ({
        part,
        // Meetings from before the parts had rows of their own.
        status: jobs.find((j) => j.stage === part)?.status ?? 'completed',
      })),
      decisions: found
        .filter((d) => d.version === shown('decisions'))
        .map((d) => ({
          id: d.id,
          kind: d.kind,
          text: d.text,
          decidedBy: d.decidedBy,
          timeMs: d.sourceMs,
          quote: d.evidenceQuote,
        })),
      actionItems: items
        .filter((i) => i.version === shown('actions'))
        .map((i) => ({
          id: i.id,
          task: i.task,
          ownerSpeakerId: i.ownerSpeakerId,
          ownerName: i.ownerName,
          dueDate: i.dueDate,
          priority: i.priority,
          status: i.status,
          timeMs: i.sourceMs,
          quote: i.evidenceQuote,
        })),
      speakersFailed: jobs.some((j) => j.stage === 'diarize' && j.status === 'failed'),
      speakers: known
        .filter((s) => heard.has(s.id))
        .map((s) => ({ id: s.id, label: s.label, name: s.displayName })),
      segments,
    };
  },

  /** Where the meeting is in processing, or undefined if the workspace has no such meeting. */
  async progress(meetingId: string, workspaceId: string) {
    const rows = await db
      .select({ status: meetings.status, job: processingJobs })
      .from(meetings)
      .leftJoin(processingJobs, eq(processingJobs.meetingId, meetings.id))
      .where(forWorkspace(workspaceId)(meetings, eq(meetings.id, meetingId)));
    if (!rows[0]) return;
    return {
      status: rows[0].status,
      // The worker writes a reason fit for people; other rows may carry raw error texts,
      // which can name hosts and keys.
      stages: rows.flatMap(({ job }) =>
        job
          ? [
              {
                stage: job.stage,
                status: job.status,
                progress: job.progress,
                error:
                  job.status === 'failed' && (STAGES as readonly string[]).includes(job.stage)
                    ? job.error
                    : null,
              },
            ]
          : [],
      ),
    };
  },

  /** Applies a person's corrections. False if the workspace has no such item in that meeting. */
  async editActionItem(ids: ItemIds, patch: z.infer<typeof editActionItemSchema>) {
    const set: Partial<typeof actionItems.$inferInsert> = {};
    if (patch.task !== undefined) set.task = patch.task;
    if (patch.dueDate !== undefined) set.dueDate = patch.dueDate;
    if (patch.status !== undefined) set.status = patch.status;
    if (patch.owner !== undefined) {
      // A name that is a speaker's links to that speaker, so renaming them follows along.
      const name = patch.owner?.toLowerCase();
      const known = name
        ? (
            await db
              .select()
              .from(speakers)
              .where(forWorkspace(ids.workspaceId)(speakers, eq(speakers.meetingId, ids.meetingId)))
          ).find((s) => s.label.toLowerCase() === name || s.displayName?.toLowerCase() === name)
        : undefined;
      set.ownerSpeakerId = known?.id ?? null;
      set.ownerName = known ? null : patch.owner || null;
    }
    // Nothing to change still has to say whether the item exists.
    const found = Object.keys(set).length
      ? db.update(actionItems).set(set).where(itemOf(ids))
      : undefined;
    const rows = found
      ? await found.returning({ id: actionItems.id })
      : await db.select({ id: actionItems.id }).from(actionItems).where(itemOf(ids));
    return rows.length > 0;
  },

  async deleteActionItem(ids: ItemIds) {
    const gone = await db.delete(actionItems).where(itemOf(ids)).returning({ id: actionItems.id });
    return gone.length > 0;
  },

  /** The storage key of the processed audio, once there is one. */
  async audioKey(meetingId: string, workspaceId: string) {
    const [file] = await db
      .select({ storageKey: mediaFiles.storageKey })
      .from(mediaFiles)
      .where(
        forWorkspace(workspaceId)(
          mediaFiles,
          eq(mediaFiles.meetingId, meetingId),
          eq(mediaFiles.kind, 'audio'),
        ),
      );
    return file?.storageKey;
  },

  /** False if the workspace has no such speaker in that meeting. */
  async renameSpeaker(
    ids: { meetingId: string; speakerId: string; workspaceId: string },
    name: string | null,
  ) {
    const changed = await db
      .update(speakers)
      .set({ displayName: name })
      .where(
        forWorkspace(ids.workspaceId)(
          speakers,
          eq(speakers.id, ids.speakerId),
          eq(speakers.meetingId, ids.meetingId),
        ),
      )
      .returning({ id: speakers.id });
    return changed.length > 0;
  },

  /** The meeting and its original file, only if both belong to the workspace. */
  async findUpload(meetingId: string, workspaceId: string) {
    const [row] = await db
      .select({ status: meetings.status, file: mediaFiles })
      .from(meetings)
      .innerJoin(mediaFiles, and(eq(mediaFiles.meetingId, meetings.id), eq(mediaFiles.kind, 'raw')))
      .where(forWorkspace(workspaceId)(meetings, eq(meetings.id, meetingId)));
    return row;
  },

  async exists(meetingId: string, workspaceId: string) {
    const [row] = await db
      .select({ id: meetings.id })
      .from(meetings)
      .where(forWorkspace(workspaceId)(meetings, eq(meetings.id, meetingId)));
    return !!row;
  },

  /**
   * Rows that belong to the meeting (segments, summaries, embeddings, ...) go with it. So do
   * questions across all meetings whose answer quotes it: their text is its text.
   */
  deleteMeeting: (meetingId: string, workspaceId: string) =>
    db.transaction(async (tx) => {
      await tx.delete(qaThreads).where(
        and(
          eq(qaThreads.workspaceId, workspaceId),
          inArray(
            qaThreads.id,
            tx
              .select({ id: qaMessages.threadId })
              .from(qaMessages)
              .where(
                and(
                  eq(qaMessages.workspaceId, workspaceId),
                  sql`${qaMessages.citations} @> ${JSON.stringify([{ meetingId }])}::jsonb`,
                ),
              ),
          ),
        ),
      );
      await tx
        .delete(meetings)
        .where(forWorkspace(workspaceId)(meetings, eq(meetings.id, meetingId)));
    }),

  setUploadId: (fileId: string, workspaceId: string, uploadId: string) =>
    db
      .update(mediaFiles)
      .set({ uploadId })
      .where(forWorkspace(workspaceId)(mediaFiles, eq(mediaFiles.id, fileId))),

  /** One 'waiting' row per stage, so progress is readable from Postgres straight away. */
  addStages: ({ meetingId, workspaceId }: StageData) =>
    db
      .insert(processingJobs)
      .values(STAGES.map((stage) => ({ meetingId, workspaceId, stage, status: 'waiting' })))
      .onConflictDoNothing(),

  /**
   * Marks one analysis part as waiting to run again. 'missing': no such meeting;
   * 'not-ready': the pipeline is still running; 'busy': it is already running.
   */
  async queuePart(ids: { meetingId: string; workspaceId: string }, part: Part) {
    const [meeting] = await db
      .select({ status: meetings.status })
      .from(meetings)
      .where(forWorkspace(ids.workspaceId)(meetings, eq(meetings.id, ids.meetingId)));
    if (!meeting) return 'missing';
    if (meeting.status !== 'ready') return 'not-ready';
    const queued = await db
      .insert(processingJobs)
      .values({ ...ids, stage: part, status: 'waiting' })
      .onConflictDoUpdate({
        target: [processingJobs.meetingId, processingJobs.stage],
        set: { status: 'waiting', error: null },
        setWhere: notInArray(processingJobs.status, ['active', 'waiting']),
      })
      .returning({ id: processingJobs.id });
    return queued.length ? 'queued' : 'busy';
  },

  /**
   * Puts a failed meeting back in the queue. Returns the stages that had failed, or null if
   * there is no such meeting or it has not failed.
   */
  async queueRetry(ids: { meetingId: string; workspaceId: string }) {
    return db.transaction(async (tx) => {
      const flipped = await tx
        .update(meetings)
        .set({ status: 'queued' })
        .where(
          forWorkspace(ids.workspaceId)(
            meetings,
            eq(meetings.id, ids.meetingId),
            eq(meetings.status, 'failed'),
          ),
        )
        .returning({ id: meetings.id });
      if (!flipped.length) return null;
      const rows = await tx
        .update(processingJobs)
        .set({ status: 'waiting', error: null })
        .where(
          forWorkspace(ids.workspaceId)(
            processingJobs,
            eq(processingJobs.meetingId, ids.meetingId),
            eq(processingJobs.status, 'failed'),
            inArray(processingJobs.stage, [...STAGES]),
          ),
        )
        .returning({ stage: processingJobs.stage });
      return rows.map((r) => r.stage as Stage);
    });
  },

  /** For when a retry was marked but its jobs could not be added. */
  async failRetry(ids: { meetingId: string; workspaceId: string }, stages: Stage[]) {
    await db
      .update(meetings)
      .set({ status: 'failed' })
      .where(forWorkspace(ids.workspaceId)(meetings, eq(meetings.id, ids.meetingId)));
    if (stages.length) {
      await db
        .update(processingJobs)
        .set({ status: 'failed', error: 'Could not be queued, so try again.' })
        .where(
          forWorkspace(ids.workspaceId)(
            processingJobs,
            eq(processingJobs.meetingId, ids.meetingId),
            inArray(processingJobs.stage, stages),
          ),
        );
    }
  },

  /** For when a part was marked waiting but its job could not be added. */
  failPart: (ids: { meetingId: string; workspaceId: string }, part: Part) =>
    db
      .update(processingJobs)
      .set({ status: 'failed', error: 'Could not be queued' })
      .where(
        forWorkspace(ids.workspaceId)(
          processingJobs,
          eq(processingJobs.meetingId, ids.meetingId),
          eq(processingJobs.stage, part),
        ),
      ),

  /** Moves a meeting on from 'uploading'; does nothing if something else already did. */
  finishUpload: (meetingId: string, workspaceId: string, status: MeetingStatus) =>
    db
      .update(meetings)
      .set({ status })
      .where(
        forWorkspace(workspaceId)(
          meetings,
          eq(meetings.id, meetingId),
          eq(meetings.status, 'uploading'),
        ),
      ),
});

export type MeetingRepository = ReturnType<typeof meetingRepository>;
