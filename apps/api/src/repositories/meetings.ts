import { desc, eq, meetings, type createDb } from '@meetmind/db';

export const meetingRepository = (db: ReturnType<typeof createDb>) => ({
  // shortcut: newest 100, no pagination; add a cursor when a workspace can have more.
  list: (workspaceId: string) =>
    db
      .select()
      .from(meetings)
      .where(eq(meetings.workspaceId, workspaceId))
      .orderBy(desc(meetings.createdAt))
      .limit(100),
});

export type MeetingRepository = ReturnType<typeof meetingRepository>;
