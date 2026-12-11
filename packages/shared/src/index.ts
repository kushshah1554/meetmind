/** Lifecycle of a meeting; mirrored by the meetings.status enum in @meetmind/db. */
export const MEETING_STATUSES = ['uploading', 'queued', 'processing', 'ready', 'failed'] as const;
export type MeetingStatus = (typeof MEETING_STATUSES)[number];
