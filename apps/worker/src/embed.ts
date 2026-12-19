import {
  actionItems,
  and,
  asc,
  createDb,
  decisions,
  eq,
  meetings,
  processingJobs,
  retrievalChunks,
  speakers,
  summaries,
  transcriptSegments,
} from '@meetmind/db';
import type { Part } from '@meetmind/shared/queue';
import { chunkTranscript, FOR_SEARCH } from './chunking.js';
import { EMBED_MODEL, type Embedder } from './llm-providers.js';
import type { Handler } from './processing.js';

const BATCH = 16;

type Document = Pick<
  typeof retrievalChunks.$inferInsert,
  'kind' | 'text' | 'startMs' | 'endMs' | 'speakers' | 'actionItemId'
>;

/**
 * Rebuilds what search looks through for one meeting: chunks of the transcript, and the
 * summary, decisions and action items as documents of their own. Running it again replaces
 * them all.
 *
 * shortcut: later edits to action items and speaker names are not re-indexed until this
 * runs again (deleting an item does remove it); enqueue it from the API once search ships.
 */
export function embedStage(deps: { db: ReturnType<typeof createDb>; embed: Embedder }): Handler {
  const { db, embed } = deps;

  return async ({ meetingId, workspaceId }, signal) => {
    const [meeting] = await db
      .select()
      .from(meetings)
      .where(and(eq(meetings.id, meetingId), eq(meetings.workspaceId, workspaceId)));
    if (!meeting) return;
    const [segments, known, jobs, summaryRows, items, found] = await Promise.all([
      db
        .select()
        .from(transcriptSegments)
        .where(eq(transcriptSegments.meetingId, meetingId))
        .orderBy(asc(transcriptSegments.startMs)),
      db.select().from(speakers).where(eq(speakers.meetingId, meetingId)),
      db.select().from(processingJobs).where(eq(processingJobs.meetingId, meetingId)),
      db.select().from(summaries).where(eq(summaries.meetingId, meetingId)),
      db
        .select()
        .from(actionItems)
        .where(and(eq(actionItems.meetingId, meetingId), eq(actionItems.verified, true))),
      db
        .select()
        .from(decisions)
        .where(and(eq(decisions.meetingId, meetingId), eq(decisions.verified, true))),
    ]);

    const names = new Map(known.map((s) => [s.id, s.displayName ?? s.label]));
    const chunks = chunkTranscript(
      segments.map((s) => ({
        ...s,
        speaker: s.speakerId ? (names.get(s.speakerId) ?? null) : null,
      })),
      FOR_SEARCH,
    );
    const documents: Document[] = chunks.map(({ lines }) => ({
      kind: 'transcript',
      // No timestamps: they mean nothing to either search, and the row has them.
      text: lines.map((l) => (l.speaker ? `${l.speaker}: ${l.text}` : l.text)).join('\n'),
      startMs: lines[0]!.startMs,
      endMs: lines.at(-1)!.endMs,
      speakers: [...new Set(lines.flatMap((l) => l.speaker ?? []))],
    }));

    // The same versions the meeting page shows.
    const shown = (part: Part) => jobs.find((j) => j.stage === part)?.version ?? 1;
    const summary = summaryRows.find((s) => s.version === shown('summary'))?.content;
    if (summary && chunks.length) {
      const { tldr, overview, topics } = summary;
      documents.push({
        kind: 'summary',
        text: [`Summary of ${meeting.title}`, tldr, overview, ...topics.map((t) => t.title)]
          .filter(Boolean)
          .join('\n'),
        startMs: 0,
        endMs: segments.at(-1)!.endMs,
        speakers: [],
      });
    }
    const at = (ms: number | null) => ({ startMs: ms ?? 0, endMs: ms ?? 0 });
    for (const d of found.filter((d) => d.version === shown('decisions'))) {
      const label = d.kind === 'decision' ? 'Decision' : 'Open question';
      documents.push({
        kind: 'decision',
        text: `${label}: ${d.text}${d.decidedBy ? ` (decided by ${d.decidedBy})` : ''}`,
        ...at(d.sourceMs),
        speakers: d.decidedBy?.split(',').map((name) => name.trim()) ?? [],
      });
    }
    for (const item of items.filter((i) => i.version === shown('actions'))) {
      const owner = (item.ownerSpeakerId && names.get(item.ownerSpeakerId)) || item.ownerName;
      const details = [owner && `owner ${owner}`, item.dueDate && `due ${item.dueDate}`]
        .filter(Boolean)
        .join(', ');
      documents.push({
        kind: 'action',
        actionItemId: item.id,
        text: `Action item: ${item.task}${details ? ` (${details})` : ''}`,
        ...at(item.sourceMs),
        speakers: owner ? [owner] : [],
      });
    }

    const vectors: number[][] = [];
    for (let i = 0; i < documents.length; i += BATCH) {
      // nomic-embed-text needs the task named; questions use `search_query: `.
      const batch = documents.slice(i, i + BATCH).map((d) => `search_document: ${d.text}`);
      vectors.push(...(await embed(batch, signal)));
    }
    signal.throwIfAborted();

    const meetingDate = (meeting.recordedAt ?? meeting.createdAt).toISOString().slice(0, 10);
    await db.transaction(async (tx) => {
      // Two runs for one meeting take turns, or both would insert.
      await tx
        .select({ id: meetings.id })
        .from(meetings)
        .where(eq(meetings.id, meetingId))
        .for('no key update');
      await tx.delete(retrievalChunks).where(eq(retrievalChunks.meetingId, meetingId));
      if (!documents.length) return;
      await tx.insert(retrievalChunks).values(
        documents.map((d, i) => ({
          ...d,
          workspaceId,
          meetingId,
          meetingDate,
          embedding: vectors[i]!,
          embeddingModel: EMBED_MODEL,
        })),
      );
    });
  };
}
