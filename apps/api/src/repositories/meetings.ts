import { and, desc, eq, mediaFiles, meetings, processingJobs, type createDb } from '@meetmind/db';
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
