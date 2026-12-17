import { z } from 'zod';

/** Lifecycle of a meeting; mirrored by the meetings.status enum in @meetmind/db. */
export const MEETING_STATUSES = ['uploading', 'queued', 'processing', 'ready', 'failed'] as const;
export type MeetingStatus = (typeof MEETING_STATUSES)[number];

// API response shapes: the API serialises with these and the web app parses with them.
export const workspaceSchema = z.object({
  id: z.string(),
  name: z.string(),
  role: z.enum(['owner', 'member', 'viewer']),
});

export const meSchema = z.object({
  user: z.object({ id: z.string(), name: z.string(), email: z.string() }),
  workspace: workspaceSchema,
  workspaces: z.array(workspaceSchema),
});

export const meetingSchema = z.object({
  id: z.string(),
  title: z.string(),
  status: z.enum(MEETING_STATUSES),
  durationMs: z.number().nullable(),
  createdAt: z.iso.datetime(),
});

export const meetingListSchema = z.object({ items: z.array(meetingSchema) });

/** Cookie holding the workspace picked in the top bar. The API only honours ones you belong to. */
export const WORKSPACE_COOKIE = 'workspace_id';
