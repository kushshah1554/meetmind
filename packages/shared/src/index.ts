import { z } from 'zod';

/** Lifecycle of a meeting; mirrored by the meetings.status enum in @meetmind/db. */
/** uploading → queued → processing → transcribed → analyzing → ready, or failed. */
export const MEETING_STATUSES = [
  'uploading',
  'queued',
  'processing',
  'transcribed',
  'analyzing',
  'ready',
  'failed',
] as const;
export type MeetingStatus = (typeof MEETING_STATUSES)[number];

// API response shapes: the API serialises with these and the web app parses with them.
export const workspaceSchema = z.object({
  id: z.string(),
  name: z.string(),
  role: z.enum(['owner', 'member', 'viewer']),
  audioRetentionDays: z.number().nullable(),
});
export const retentionSchema = z.object({
  audioRetentionDays: z.number().int().min(1).max(3650).nullable(),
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
  transcriptionProvider: z.string().nullable(),
  createdAt: z.iso.datetime(),
});

export const meetingListSchema = z.object({ items: z.array(meetingSchema) });

/** Cookie holding the workspace picked in the top bar. The API only honours ones you belong to. */
export const WORKSPACE_COOKIE = 'workspace_id';

export const MAX_UPLOAD_BYTES = 500 * 1024 * 1024;
/** Files above this go up in parts, so a dropped connection resends one part, not the file. */
export const MULTIPART_THRESHOLD_BYTES = 100 * 1024 * 1024;
export const PART_SIZE_BYTES = 10 * 1024 * 1024;

// The extension only picks a label; the worker checks the real content with ffprobe.
export const UPLOAD_TYPES: Record<string, string> = {
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  webm: 'video/webm',
  mp4: 'video/mp4',
  ogg: 'audio/ogg',
};

export const uploadTypeFor = (filename: string): string | undefined => {
  const extension = filename.slice(filename.lastIndexOf('.') + 1).toLowerCase();
  return Object.hasOwn(UPLOAD_TYPES, extension) ? UPLOAD_TYPES[extension] : undefined;
};

export const createMeetingSchema = z.object({
  filename: z
    .string()
    .max(255)
    .refine((name) => uploadTypeFor(name) !== undefined, 'Unsupported file type'),
  size: z.number().int().positive().max(MAX_UPLOAD_BYTES),
});

export const uploadPlanSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('single'), url: z.string(), contentType: z.string() }),
  z.object({
    type: z.literal('multipart'),
    partSize: z.number(),
    uploaded: z.array(z.number()),
    parts: z.array(z.object({ number: z.number(), url: z.string() })),
  }),
]);

export const createdMeetingSchema = z.object({ meetingId: z.string(), upload: uploadPlanSchema });

export const transcriptViewSchema = z.object({
  title: z.string(),
  status: z.enum(MEETING_STATUSES),
  /** Why there are no speaker labels, when labelling was tried and failed. */
  speakersFailed: z.boolean(),
  /** The three analysis steps, each of which can fail or be run again on its own. */
  parts: z.array(
    z.object({ part: z.enum(['summary', 'actions', 'decisions']), status: z.string() }),
  ),
  /** Decisions and open questions the transcript backs up. */
  decisions: z.array(
    z.object({
      id: z.string(),
      kind: z.enum(['decision', 'open_question']),
      text: z.string(),
      decidedBy: z.string().nullable(),
      timeMs: z.number().nullable(),
      quote: z.string().nullable(),
    }),
  ),
  actionItems: z.array(
    z.object({
      id: z.string(),
      task: z.string(),
      /** A speaker of this meeting, or else a name that was said. */
      ownerSpeakerId: z.string().nullable(),
      ownerName: z.string().nullable(),
      dueDate: z.string().nullable(),
      priority: z.string().nullable(),
      status: z.enum(['open', 'done']),
      timeMs: z.number().nullable(),
      quote: z.string().nullable(),
    }),
  ),
  summary: z
    .object({
      tldr: z.string(),
      topics: z.array(z.object({ title: z.string(), timeMs: z.number() })),
      overview: z.string(),
    })
    .nullable(),
  speakers: z.array(z.object({ id: z.string(), label: z.string(), name: z.string().nullable() })),
  segments: z.array(
    z.object({
      id: z.string(),
      startMs: z.number(),
      endMs: z.number(),
      text: z.string(),
      speakerId: z.string().nullable(),
    }),
  ),
});

/** What a person may correct on an action item. An empty owner clears it. */
export const editActionItemSchema = z.object({
  task: z.string().trim().min(1).max(500).optional(),
  /** A speaker's name or label, or any other name. */
  owner: z.string().trim().max(80).nullable().optional(),
  dueDate: z.iso.date().nullable().optional(),
  status: z.enum(['open', 'done']).optional(),
});

/** An empty name goes back to the label. */
export const renameSpeakerSchema = z.object({ name: z.string().trim().max(80) });

/** Sent on GET /meetings/:id/events each time it changes. */
export const meetingProgressSchema = z.object({
  status: z.enum(MEETING_STATUSES),
  stages: z.array(
    z.object({
      stage: z.string(),
      status: z.string(),
      progress: z.number().nullable(),
      /** Why a stage failed, in words for a person. Null unless it did. */
      error: z.string().nullable(),
    }),
  ),
});
export type MeetingProgress = z.infer<typeof meetingProgressSchema>;

export const meetingAudioSchema = z.object({
  /** Temporary link straight to storage. */
  url: z.string(),
  /** Loudness from 0 to 1 in equal slices of the recording, for the waveform. */
  peaks: z.array(z.number()),
});

/** Stored with every vector: those of different models cannot be compared. */
export const EMBED_MODEL = 'nomic-embed-text';

export const SEARCH_MODES = ['hybrid', 'keyword', 'vector'] as const;

export const searchQuerySchema = z.object({
  mode: z.enum(SEARCH_MODES).default('hybrid'),
  /** Web search syntax: "exact phrase", or, -without. */
  q: z.string().trim().min(1).max(200),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  speaker: z.string().trim().min(1).max(100).optional(),
  meetingId: z.uuid().optional(),
  page: z.coerce.number().int().min(1).max(100).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const searchResultsSchema = z.object({
  items: z.array(
    z.object({
      id: z.uuid(),
      meetingId: z.uuid(),
      title: z.string(),
      meetingDate: z.iso.date(),
      kind: z.enum(['transcript', 'summary', 'decision', 'action']),
      startMs: z.number(),
      endMs: z.number(),
      speakers: z.array(z.string()),
      // In pieces rather than HTML: transcript text must never be rendered as markup.
      snippet: z.array(z.object({ text: z.string(), match: z.boolean() })),
    }),
  ),
  hasMore: z.boolean(),
  /** Search by meaning was unavailable, so a hybrid search used keywords only. */
  degraded: z.boolean(),
});

/** Everyone the search can be narrowed to. */
export const speakerListSchema = z.object({ items: z.array(z.string()) });

export const askSchema = z.object({ question: z.string().trim().min(1).max(500) });

export const askAllSchema = askSchema.extend({ threadId: z.uuid().optional() });

const sourceSchema = z.object({
  n: z.number(),
  text: z.string(),
  startMs: z.number(),
  /** When each line starts: [2.5] cites the fifth line of source 2. Absent if it has one moment. */
  lines: z.array(z.number()).optional(),
  speakers: z.array(z.string()),
  // Set when the question was about many meetings.
  meetingId: z.uuid().optional(),
  title: z.string().optional(),
  meetingDate: z.string().optional(),
});

/** What the answer stream sends, one per Server-Sent Event. */
export const askEventSchema = z.discriminatedUnion('type', [
  /** The excerpts the answer cites as [n]. */
  z.object({
    type: z.literal('sources'),
    sources: z.array(sourceSchema),
    /** How the question was understood, if it was narrowed or reworded. */
    searched: z.string().optional(),
  }),
  z.object({ type: z.literal('delta'), text: z.string() }),
  z.object({ type: z.literal('done'), threadId: z.uuid().optional() }),
  z.object({ type: z.literal('error'), message: z.string() }),
]);
export type AskEvent = z.infer<typeof askEventSchema>;

export const threadListSchema = z.object({
  items: z.array(z.object({ id: z.uuid(), title: z.string() })),
});

export const threadSchema = z.object({
  messages: z.array(
    z.object({
      role: z.enum(['user', 'assistant']),
      content: z.string(),
      sources: z.array(sourceSchema),
    }),
  ),
});

export const EMAIL_TONES = ['formal', 'friendly', 'brief'] as const;
export const generateEmailSchema = z.object({ tone: z.enum(EMAIL_TONES) });
export const emailSchema = z.object({
  // One line, so it cannot add headers to the message.
  subject: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^[^\r\n]*$/),
  body: z.string().trim().min(1).max(20_000),
});
export const saveEmailSchema = emailSchema.extend({ tone: z.enum(EMAIL_TONES) });
export const emailDraftSchema = saveEmailSchema.extend({ id: z.uuid(), createdAt: z.string() });
export type EmailDraft = z.infer<typeof emailDraftSchema>;
/** Newest first. */
export const emailDraftsSchema = z.object({ items: z.array(emailDraftSchema) });
export const emailEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('draft'), draft: emailDraftSchema }),
  z.object({ type: z.literal('error'), message: z.string() }),
]);
export type EmailEvent = z.infer<typeof emailEventSchema>;

export const memberListSchema = z.object({
  items: z.array(
    z.object({
      userId: z.string(),
      name: z.string(),
      email: z.string(),
      role: workspaceSchema.shape.role,
    }),
  ),
});
export const changeRoleSchema = z.object({ role: workspaceSchema.shape.role });
/** Owners are made by changing a member's role, never by a link. */
export const createInviteSchema = z.object({ role: z.enum(['member', 'viewer']) });
export const inviteSchema = z.object({ token: z.string(), expiresAt: z.string() });
export const tokenSchema = z.object({ token: z.string().min(20).max(100) });

export const createShareSchema = z.object({
  days: z.number().int().min(1).max(30),
  hideAudio: z.boolean(),
});
export const shareSchema = z.object({
  id: z.uuid(),
  expiresAt: z.string(),
  hideAudio: z.boolean(),
});
export const createdShareSchema = shareSchema.extend({ token: z.string() });
export const shareListSchema = z.object({ items: z.array(shareSchema) });
/** What a share link shows: listed field by field, so nothing else can slip out. */
export const sharedMeetingSchema = transcriptViewSchema
  .pick({
    title: true,
    summary: true,
    actionItems: true,
    decisions: true,
    speakers: true,
    segments: true,
  })
  .extend({ audio: meetingAudioSchema.nullable(), expiresAt: z.string() });

export const trackerQuerySchema = z.object({
  status: z.enum(['open', 'done', 'all']).default('open'),
  /** Only what is assigned to the person asking. */
  mine: z.stringbool().default(true),
});
export const trackerSchema = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      meetingId: z.string(),
      meetingTitle: z.string(),
      task: z.string(),
      owner: z.string().nullable(),
      dueDate: z.string().nullable(),
      priority: z.string().nullable(),
      status: z.enum(['open', 'done']),
      timeMs: z.number().nullable(),
      quote: z.string().nullable(),
    }),
  ),
});
export type TrackedItem = z.infer<typeof trackerSchema>['items'][number];
