import { MEETING_STATUSES } from '@meetmind/shared';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  customType,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  unique,
  uuid,
  vector,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

export const meetingStatus = pgEnum('meeting_status', MEETING_STATUSES);
export const memberRole = pgEnum('member_role', ['owner', 'member', 'viewer']);
export const mediaKind = pgEnum('media_kind', ['raw', 'audio', 'chunk']);
export const actionStatus = pgEnum('action_status', ['open', 'done']);
export const decisionKind = pgEnum('decision_kind', ['decision', 'open_question']);
export const chunkKind = pgEnum('chunk_kind', ['transcript', 'summary', 'decision', 'action']);
export const qaRole = pgEnum('qa_role', ['user', 'assistant']);

const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });
const id = () => uuid().primaryKey().defaultRandom();
const createdAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());
const workspaceId = () =>
  uuid()
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' });

// Composite (parent_id, workspace_id) foreign keys below make the database reject a row
// that claims one workspace but points into another.
const inMeeting = (t: { meetingId: AnyPgColumn; workspaceId: AnyPgColumn }) =>
  foreignKey({
    columns: [t.meetingId, t.workspaceId],
    foreignColumns: [meetings.id, meetings.workspaceId],
  }).onDelete('cascade');

export const users = pgTable('users', {
  id: id(),
  email: text().notNull().unique(),
  name: text().notNull(),
  emailVerified: boolean().notNull().default(false),
  image: text(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// sessions, accounts and verifications belong to BetterAuth; it reads and writes them.
const userId = () =>
  uuid()
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' });
const time = () => timestamp({ withTimezone: true });

export const sessions = pgTable(
  'sessions',
  {
    id: id(),
    userId: userId(),
    token: text().notNull().unique(),
    expiresAt: time().notNull(),
    ipAddress: text(),
    userAgent: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index().on(t.userId)],
);

export const accounts = pgTable(
  'accounts',
  {
    id: id(),
    userId: userId(),
    accountId: text().notNull(),
    providerId: text().notNull(),
    accessToken: text(),
    refreshToken: text(),
    idToken: text(),
    accessTokenExpiresAt: time(),
    refreshTokenExpiresAt: time(),
    scope: text(),
    password: text(), // hashed by BetterAuth
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index().on(t.userId), unique().on(t.providerId, t.accountId)],
);

export const verifications = pgTable(
  'verifications',
  {
    id: id(),
    identifier: text().notNull(),
    value: text().notNull(),
    expiresAt: time().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index().on(t.identifier)],
);

export const workspaces = pgTable('workspaces', {
  id: id(),
  name: text().notNull(),
  /** Recordings older than this many days are deleted; the transcript stays. Null keeps them. */
  audioRetentionDays: integer(),
  createdAt: createdAt(),
});

export const memberships = pgTable(
  'memberships',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    workspaceId: workspaceId(),
    role: memberRole().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.workspaceId] }),
    index().on(t.workspaceId, t.createdAt),
  ],
);

export const meetings = pgTable(
  'meetings',
  {
    id: id(),
    workspaceId: workspaceId(),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    title: text().notNull(),
    status: meetingStatus().notNull().default('uploading'),
    durationMs: integer(),
    recordedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    unique().on(t.id, t.workspaceId),
    index().on(t.workspaceId, t.createdAt),
    index().on(t.createdBy),
  ],
);

export const mediaFiles = pgTable(
  'media_files',
  {
    id: id(),
    workspaceId: workspaceId(),
    meetingId: uuid().notNull(),
    kind: mediaKind().notNull(),
    storageKey: text().notNull().unique(),
    mime: text().notNull(),
    size: bigint({ mode: 'number' }).notNull(), // bytes
    checksum: text(),
    uploadId: text(), // S3 multipart upload, while one is open
    offsetMs: integer(), // chunks only
    createdAt: createdAt(),
  },
  (t) => [inMeeting(t), index().on(t.meetingId), index().on(t.workspaceId, t.createdAt)],
);

export const speakers = pgTable(
  'speakers',
  {
    id: id(),
    workspaceId: workspaceId(),
    meetingId: uuid().notNull(),
    label: text().notNull(), // SPEAKER_00
    displayName: text(),
    createdAt: createdAt(),
  },
  (t) => [
    inMeeting(t),
    unique().on(t.meetingId, t.label),
    unique().on(t.id, t.meetingId),
    index().on(t.workspaceId, t.createdAt),
  ],
);

export const transcriptSegments = pgTable(
  'transcript_segments',
  {
    id: id(),
    workspaceId: workspaceId(),
    meetingId: uuid().notNull(),
    speakerId: uuid(),
    startMs: integer().notNull(),
    endMs: integer().notNull(),
    text: text().notNull(),
    confidence: real(),
    createdAt: createdAt(),
  },
  (t) => [
    inMeeting(t),
    // the speaker must belong to the same meeting
    foreignKey({
      columns: [t.speakerId, t.meetingId],
      foreignColumns: [speakers.id, speakers.meetingId],
    }),
    index().on(t.meetingId, t.startMs),
    index().on(t.speakerId),
    index().on(t.workspaceId, t.createdAt),
  ],
);

export const llmCalls = pgTable(
  'llm_calls',
  {
    id: id(),
    workspaceId: workspaceId(),
    meetingId: uuid(), // null for calls not tied to one meeting
    provider: text().notNull(),
    model: text().notNull(),
    promptVersion: text().notNull(),
    inputTokens: integer(),
    outputTokens: integer(),
    latencyMs: integer(),
    success: boolean().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    inMeeting(t),
    unique().on(t.id, t.workspaceId),
    index().on(t.meetingId),
    index().on(t.workspaceId, t.createdAt),
  ],
);

export type SummaryContent = {
  tldr: string;
  topics: { title: string; timeMs: number }[];
  overview: string;
};

export const summaries = pgTable(
  'summaries',
  {
    id: id(),
    workspaceId: workspaceId(),
    meetingId: uuid().notNull(),
    llmCallId: uuid(), // the call that wrote the final text
    promptVersion: text().notNull(), // every prompt that went into it
    content: jsonb().$type<SummaryContent>().notNull(),
    version: integer().notNull().default(1), // running it again adds a version, never overwrites
    createdAt: createdAt(),
  },
  (t) => [
    inMeeting(t),
    foreignKey({
      columns: [t.llmCallId, t.workspaceId],
      foreignColumns: [llmCalls.id, llmCalls.workspaceId],
    }),
    unique().on(t.meetingId, t.version),
    index().on(t.llmCallId),
    index().on(t.workspaceId, t.createdAt),
  ],
);

export const actionItems = pgTable(
  'action_items',
  {
    id: id(),
    workspaceId: workspaceId(),
    meetingId: uuid().notNull(),
    ownerSpeakerId: uuid(), // set when the owner is one of the meeting's speakers
    ownerName: text(), // otherwise, a name that was said in the meeting
    task: text().notNull(),
    dueDate: date(),
    priority: text(),
    status: actionStatus().notNull().default('open'),
    sourceMs: integer(),
    evidenceQuote: text(),
    verified: boolean().notNull().default(false),
    version: integer().notNull().default(1),
    createdAt: createdAt(),
  },
  (t) => [
    inMeeting(t),
    foreignKey({
      columns: [t.ownerSpeakerId, t.meetingId],
      foreignColumns: [speakers.id, speakers.meetingId],
    }),
    index().on(t.meetingId),
    index().on(t.ownerSpeakerId),
    index().on(t.workspaceId, t.createdAt),
  ],
);

export const decisions = pgTable(
  'decisions',
  {
    id: id(),
    workspaceId: workspaceId(),
    meetingId: uuid().notNull(),
    kind: decisionKind().notNull(),
    text: text().notNull(),
    decidedBy: text(), // names as said in the meeting, comma separated; decisions only
    sourceMs: integer(),
    evidenceQuote: text(),
    verified: boolean().notNull().default(false),
    version: integer().notNull().default(1),
    createdAt: createdAt(),
  },
  (t) => [inMeeting(t), index().on(t.meetingId), index().on(t.workspaceId, t.createdAt)],
);

export const retrievalChunks = pgTable(
  'retrieval_chunks',
  {
    id: id(),
    workspaceId: workspaceId(),
    meetingId: uuid().notNull(),
    kind: chunkKind().notNull(),
    // Set for an action item's document, so that deleting the item deletes it too.
    actionItemId: uuid().references(() => actionItems.id, { onDelete: 'cascade' }),
    text: text().notNull(),
    embedding: vector({ dimensions: 768 }),
    embeddingModel: text().notNull(), // vectors of different models cannot be compared
    speakers: text().array().notNull(),
    meetingDate: date().notNull(),
    // For keyword search; Postgres keeps it in step with the text.
    searchText: tsvector().generatedAlwaysAs(sql`to_tsvector('english', "text")`),
    startMs: integer().notNull(),
    endMs: integer().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    inMeeting(t),
    index().on(t.meetingId),
    index().on(t.actionItemId),
    index().on(t.workspaceId, t.createdAt),
    index().using('hnsw', t.embedding.op('vector_cosine_ops')),
    index().using('gin', t.searchText),
  ],
);

export const processingJobs = pgTable(
  'processing_jobs',
  {
    id: id(),
    workspaceId: workspaceId(),
    meetingId: uuid().notNull(),
    stage: text().notNull(),
    status: text().notNull(),
    provider: text(), // who did the work, where there is a choice (transcribe: local or groq)
    attempts: integer().notNull().default(0),
    progress: integer(), // percent, for a stage that can tell
    version: integer(), // an analysis part: the version it last saved, which is the one shown
    error: text(),
    createdAt: createdAt(),
  },
  (t) => [inMeeting(t), unique().on(t.meetingId, t.stage), index().on(t.workspaceId, t.createdAt)],
);

export const qaThreads = pgTable(
  'qa_threads',
  {
    id: id(),
    workspaceId: workspaceId(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    meetingId: uuid(), // null = ask across all meetings
    createdAt: createdAt(),
  },
  (t) => [
    inMeeting(t),
    unique().on(t.id, t.workspaceId),
    index().on(t.userId),
    index().on(t.meetingId),
    index().on(t.workspaceId, t.createdAt),
  ],
);

export const qaMessages = pgTable(
  'qa_messages',
  {
    id: id(),
    workspaceId: workspaceId(),
    threadId: uuid().notNull(),
    role: qaRole().notNull(),
    content: text().notNull(),
    citations: jsonb(),
    createdAt: createdAt(),
  },
  (t) => [
    foreignKey({
      columns: [t.threadId, t.workspaceId],
      foreignColumns: [qaThreads.id, qaThreads.workspaceId],
    }).onDelete('cascade'),
    index().on(t.threadId, t.createdAt),
    index().on(t.workspaceId, t.createdAt),
  ],
);

/** Every generated or saved follow-up email: the rows of a meeting are its version history. */
export const emailDrafts = pgTable(
  'email_drafts',
  {
    id: id(),
    workspaceId: workspaceId(),
    meetingId: uuid().notNull(),
    tone: text().notNull(),
    subject: text().notNull(),
    body: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    inMeeting(t),
    index().on(t.meetingId, t.createdAt),
    index().on(t.workspaceId, t.createdAt),
  ],
);

/** A link that lets one person join. Only the hash of its token is stored. */
export const workspaceInvites = pgTable(
  'workspace_invites',
  {
    id: id(),
    workspaceId: workspaceId(),
    role: memberRole().notNull(),
    tokenHash: text().notNull().unique(),
    expiresAt: time().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.workspaceId, t.createdAt)],
);

/** A link that lets anyone holding it read one meeting until it expires or is removed. */
export const shareLinks = pgTable(
  'share_links',
  {
    id: id(),
    workspaceId: workspaceId(),
    meetingId: uuid().notNull(),
    tokenHash: text().notNull().unique(),
    hideAudio: boolean().notNull(),
    expiresAt: time().notNull(),
    createdAt: createdAt(),
  },
  (t) => [inMeeting(t), index().on(t.meetingId), index().on(t.workspaceId, t.createdAt)],
);
