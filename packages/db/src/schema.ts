import { MEETING_STATUSES } from '@meetmind/shared';
import {
  type AnyPgColumn,
  bigint,
  boolean,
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

export const meetingStatus = pgEnum('meeting_status', MEETING_STATUSES);
export const memberRole = pgEnum('member_role', ['owner', 'member', 'viewer']);
export const mediaKind = pgEnum('media_kind', ['raw', 'audio', 'chunk']);
export const actionStatus = pgEnum('action_status', ['open', 'done']);
export const decisionKind = pgEnum('decision_kind', ['decision', 'open_question']);
export const qaRole = pgEnum('qa_role', ['user', 'assistant']);

const id = () => uuid().primaryKey().defaultRandom();
const createdAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();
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
  createdAt: createdAt(),
});

export const workspaces = pgTable('workspaces', {
  id: id(),
  name: text().notNull(),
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
    createdAt: createdAt(),
  },
  (t) => [
    inMeeting(t),
    unique().on(t.id, t.workspaceId),
    index().on(t.meetingId),
    index().on(t.workspaceId, t.createdAt),
  ],
);

export const summaries = pgTable(
  'summaries',
  {
    id: id(),
    workspaceId: workspaceId(),
    meetingId: uuid().notNull(),
    llmCallId: uuid(),
    content: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    inMeeting(t),
    foreignKey({
      columns: [t.llmCallId, t.workspaceId],
      foreignColumns: [llmCalls.id, llmCalls.workspaceId],
    }),
    index().on(t.meetingId),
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
    ownerSpeakerId: uuid(),
    task: text().notNull(),
    dueDate: date(),
    priority: text(),
    status: actionStatus().notNull().default('open'),
    sourceMs: integer(),
    evidenceQuote: text(),
    verified: boolean().notNull().default(false),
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
    sourceMs: integer(),
    evidenceQuote: text(),
    verified: boolean().notNull().default(false),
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
    text: text().notNull(),
    embedding: vector({ dimensions: 768 }), // nomic-embed-text; null until embedded
    startMs: integer().notNull(),
    endMs: integer().notNull(),
    createdAt: createdAt(),
  },
  (t) => [inMeeting(t), index().on(t.meetingId), index().on(t.workspaceId, t.createdAt)],
);

export const processingJobs = pgTable(
  'processing_jobs',
  {
    id: id(),
    workspaceId: workspaceId(),
    meetingId: uuid().notNull(),
    stage: text().notNull(),
    status: text().notNull(),
    attempts: integer().notNull().default(0),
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
