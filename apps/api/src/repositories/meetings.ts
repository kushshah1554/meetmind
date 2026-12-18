import {
  actionItems,
  and,
  asc,
  decisions,
  desc,
  eq,
  mediaFiles,
  meetings,
  processingJobs,
  speakers,
  summaries,
  transcriptSegments,
  type createDb,
} from '@meetmind/db';
import type { MeetingStatus } from '@meetmind/shared';
import { STAGES, type StageData } from '@meetmind/shared/queue';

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
      .where(eq(meetings.workspaceId, workspaceId))
      .orderBy(desc(meetings.createdAt))
      .limit(100),

  createUpload: ({ meetingId: id, workspaceId, createdBy, title, ...file }: NewUpload) =>
    db.transaction(async (tx) => {
      await tx.insert(meetings).values({ id, workspaceId, createdBy, title });
      await tx.insert(mediaFiles).values({ ...file, workspaceId, meetingId: id, kind: 'raw' });
    }),

  async transcript(meetingId: string, workspaceId: string) {
    const [meeting] = await db
      .select()
      .from(meetings)
      .where(and(eq(meetings.id, meetingId), eq(meetings.workspaceId, workspaceId)));
    if (!meeting) return;
    const [segments, known, jobs, [summary], items, found] = await Promise.all([
      db
        .select()
        .from(transcriptSegments)
        .where(eq(transcriptSegments.meetingId, meetingId))
        .orderBy(asc(transcriptSegments.startMs)),
      db
        .select()
        .from(speakers)
        .where(eq(speakers.meetingId, meetingId))
        .orderBy(asc(speakers.label)),
      db.select().from(processingJobs).where(eq(processingJobs.meetingId, meetingId)),
      db.select().from(summaries).where(eq(summaries.meetingId, meetingId)),
      db
        .select()
        .from(actionItems)
        // Items the grounding check could not back up are kept for counting, never shown.
        .where(and(eq(actionItems.meetingId, meetingId), eq(actionItems.verified, true)))
        .orderBy(asc(actionItems.sourceMs)),
      db
        .select()
        .from(decisions)
        .where(and(eq(decisions.meetingId, meetingId), eq(decisions.verified, true)))
        .orderBy(asc(decisions.sourceMs)),
    ]);
    // A speaker left over from an earlier run has no lines and is not shown.
    const heard = new Set(segments.map((s) => s.speakerId));
    return {
      title: meeting.title,
      status: meeting.status,
      summary: summary?.content ?? null,
      decisions: found.map((d) => ({
        id: d.id,
        kind: d.kind,
        text: d.text,
        decidedBy: d.decidedBy,
        timeMs: d.sourceMs,
        quote: d.evidenceQuote,
      })),
      actionItems: items.map((i) => ({
        id: i.id,
        task: i.task,
        ownerSpeakerId: i.ownerSpeakerId,
        ownerName: i.ownerName,
        dueDate: i.dueDate,
        priority: i.priority,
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
      .where(and(eq(meetings.id, meetingId), eq(meetings.workspaceId, workspaceId)));
    if (!rows[0]) return;
    return {
      status: rows[0].status,
      // Without the error texts: they can name hosts and keys.
      stages: rows.flatMap(({ job }) =>
        job ? [{ stage: job.stage, status: job.status, progress: job.progress }] : [],
      ),
    };
  },

  /** The storage key of the processed audio, once there is one. */
  async audioKey(meetingId: string, workspaceId: string) {
    const [file] = await db
      .select({ storageKey: mediaFiles.storageKey })
      .from(mediaFiles)
      .where(
        and(
          eq(mediaFiles.meetingId, meetingId),
          eq(mediaFiles.workspaceId, workspaceId),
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
        and(
          eq(speakers.id, ids.speakerId),
          eq(speakers.meetingId, ids.meetingId),
          eq(speakers.workspaceId, ids.workspaceId),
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
      .where(and(eq(meetings.id, meetingId), eq(meetings.workspaceId, workspaceId)));
    return row;
  },

  setUploadId: (fileId: string, uploadId: string) =>
    db.update(mediaFiles).set({ uploadId }).where(eq(mediaFiles.id, fileId)),

  /** One 'waiting' row per stage, so progress is readable from Postgres straight away. */
  addStages: ({ meetingId, workspaceId }: StageData) =>
    db
      .insert(processingJobs)
      .values(STAGES.map((stage) => ({ meetingId, workspaceId, stage, status: 'waiting' })))
      .onConflictDoNothing(),

  /** Moves a meeting on from 'uploading'; does nothing if something else already did. */
  finishUpload: (meetingId: string, status: MeetingStatus) =>
    db
      .update(meetings)
      .set({ status })
      .where(and(eq(meetings.id, meetingId), eq(meetings.status, 'uploading'))),
});

export type MeetingRepository = ReturnType<typeof meetingRepository>;
