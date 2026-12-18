import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  and,
  asc,
  actionItems,
  createDb,
  eq,
  meetings,
  processingJobs,
  speakers,
  summaries,
  transcriptSegments,
} from '@meetmind/db';
import { UnrecoverableError } from 'bullmq';
import { z } from 'zod';
import { type Chunk, chunkTranscript } from './chunking.js';
import { type Embedder, LlmError } from './llm-providers.js';
import { BadOutput, type Llm } from './llm.js';
import type { Handler } from './processing.js';
import { ACTIONS, actionsSchema, ground, type Item, mergeItems } from './actions.js';
import { clock, parseClock, timeIn } from './times.js';

const MAP = 'summary-map.v1';
const REDUCE = 'summary-reduce.v1';
// Prompts are files, so a change shows up in review and gets a new version number.
const load = (name: string) =>
  readFileSync(new URL(`../prompts/${name}.md`, import.meta.url), 'utf8');
const prompts = { [MAP]: load(MAP), [REDUCE]: load(REDUCE), [ACTIONS]: load(ACTIONS) };

const SLACK_MS = 60_000;
const mapSchema = (from: number, to: number) => {
  const time = timeIn(from - SLACK_MS, to + SLACK_MS);
  return z.object({
    keyPoints: z.array(z.object({ time, point: z.string() })),
    topics: z.array(z.object({ time, topic: z.string() })),
    quotes: z.array(z.object({ time, speaker: z.string().nullable(), quote: z.string() })),
  });
};
type Notes = z.infer<ReturnType<typeof mapSchema>>;

const reduceSchema = (to: number) =>
  z.object({
    tldr: z.string(),
    topics: z.array(z.object({ title: z.string(), time: timeIn(0, to + SLACK_MS) })),
    overview: z.string(),
  });

function renderNotes(parts: { chunk: Chunk; notes: Notes }[]) {
  return parts
    .map(({ chunk, notes }, i) => {
      const span = `${clock(chunk.lines[0]!.startMs)} to ${clock(chunk.lines.at(-1)!.endMs)}`;
      return [
        `Part ${i + 1} (${span})`,
        ...notes.keyPoints.map((n) => `- [${n.time}] ${n.point}`),
        ...notes.topics.map((n) => `- Topic [${n.time}] ${n.topic}`),
        ...notes.quotes.map((n) => `- Quote [${n.time}] ${n.speaker ?? 'Someone'}: "${n.quote}"`),
      ].join('\n');
    })
    .join('\n\n');
}

export function analyzeStage(deps: {
  db: ReturnType<typeof createDb>;
  llm: Pick<Llm, 'generateStructured'>;
  embed?: Embedder;
  notify?: (meetingId: string) => void;
}): Handler {
  const { db, llm, embed, notify } = deps;

  return async ({ meetingId, workspaceId }, signal, checkpoint) => {
    const meeting = { workspaceId, meetingId };
    const [rows, named, [row]] = await Promise.all([
      db
        .select()
        .from(transcriptSegments)
        .where(
          and(
            eq(transcriptSegments.meetingId, meetingId),
            eq(transcriptSegments.workspaceId, workspaceId),
          ),
        )
        .orderBy(asc(transcriptSegments.startMs)),
      db.select().from(speakers).where(eq(speakers.meetingId, meetingId)),
      db.select().from(meetings).where(eq(meetings.id, meetingId)),
    ]);
    // "Friday" in the recording means the Friday after this day.
    const when = (row?.recordedAt ?? row?.createdAt ?? new Date()).toISOString().slice(0, 10);
    const weekday = new Date(when).toLocaleDateString('en-US', {
      weekday: 'long',
      timeZone: 'UTC',
    });
    const names = new Map(named.map((s) => [s.id, s.displayName ?? s.label]));
    const chunks = chunkTranscript(
      rows.map((s) => ({ ...s, speaker: s.speakerId ? (names.get(s.speakerId) ?? null) : null })),
    );

    const save = (
      content: { tldr: string; topics: { title: string; timeMs: number }[]; overview: string },
      extra: { callId: string | null; promptVersion: string },
    ) =>
      db
        .insert(summaries)
        .values({
          ...meeting,
          llmCallId: extra.callId,
          promptVersion: extra.promptVersion,
          content,
        })
        .onConflictDoUpdate({
          target: summaries.meetingId,
          set: { llmCallId: extra.callId, promptVersion: extra.promptVersion, content },
        });
    if (!chunks.length) {
      await save(
        { tldr: 'No speech was found in this recording.', topics: [], overview: '' },
        { callId: null, promptVersion: 'none' },
      );
      return;
    }

    const progress = async (done: number) => {
      await db
        .update(processingJobs)
        .set({ progress: Math.round((done / (2 * chunks.length + 1)) * 100) })
        .where(and(eq(processingJobs.meetingId, meetingId), eq(processingJobs.stage, 'analyze')));
      notify?.(meetingId);
    };
    // Bad output will not get better on its own, and a refused key stays refused.
    const unrecoverable = (error: unknown) => {
      const stays = error instanceof BadOutput || (error instanceof LlmError && !error.retryable);
      return stays ? new UnrecoverableError((error as Error).message) : error;
    };

    const extract = async (chunk: Chunk) => {
      const from = chunk.lines[0]!.startMs;
      const to = chunk.lines.at(-1)!.endMs;
      const { data } = await llm.generateStructured('extract', {
        ...meeting,
        promptVersion: ACTIONS,
        system: prompts[ACTIONS],
        prompt: `Meeting date: ${weekday} ${when}\n\n<transcript>\n${chunk.text}\n</transcript>`,
        schema: actionsSchema(from, to, when),
        signal,
      });
      return data.items;
    };

    try {
      // Map: notes on each chunk, one at a time (a local model cannot do two at once).
      const parts: { chunk: Chunk; notes: Notes }[] = [];
      for (const [i, chunk] of chunks.entries()) {
        // Kept on the job, so a retry does not pay for finished chunks again.
        const key = `${MAP}:${createHash('sha1').update(chunk.text).digest('hex')}`;
        let notes = checkpoint.done[key] as Notes | undefined;
        if (!notes) {
          const from = chunk.lines[0]!.startMs;
          const to = chunk.lines.at(-1)!.endMs;
          ({ data: notes } = await llm.generateStructured('extract', {
            ...meeting,
            promptVersion: MAP,
            system: prompts[MAP],
            prompt: `<transcript>\n${chunk.text}\n</transcript>`,
            schema: mapSchema(from, to),
            signal,
          }));
          await checkpoint.save(key, notes);
        }
        parts.push({ chunk, notes });
        await progress(i + 1);
      }

      // Reduce: one summary from all the notes.
      const end = chunks.at(-1)!.lines.at(-1)!.endMs;
      const { data, callId } = await llm.generateStructured('summary', {
        ...meeting,
        promptVersion: REDUCE,
        system: prompts[REDUCE],
        prompt: `<notes>\n${renderNotes(parts)}\n</notes>`,
        schema: reduceSchema(end),
        signal,
      });
      signal.throwIfAborted();
      await save(
        {
          tldr: data.tldr,
          topics: data.topics.map((t) => ({ title: t.title, timeMs: parseClock(t.time)! })),
          overview: data.overview,
        },
        { callId, promptVersion: `${MAP}+${REDUCE}` },
      );
      await progress(chunks.length + 1);

      // Action items, chunk by chunk, then one list without the overlap's repeats.
      const found: Item[] = [];
      for (const [i, chunk] of chunks.entries()) {
        const key = `${ACTIONS}:${createHash('sha1')
          .update(when + chunk.text)
          .digest('hex')}`;
        let items = checkpoint.done[key] as Awaited<ReturnType<typeof extract>> | undefined;
        if (!items) {
          items = await extract(chunk);
          await checkpoint.save(key, items);
        }
        const { items: grounded, dropped } = ground(
          items,
          chunk.lines,
          named.flatMap((s) => [s.label, ...(s.displayName ? [s.displayName] : [])]),
        );
        if (dropped)
          console.warn(`worker: ${meetingId} dropped ${dropped} ungrounded action items`);
        found.push(...grounded);
        await progress(chunks.length + 1 + i + 1);
      }
      const merged = await mergeItems(found, embed && ((texts) => embed(texts, signal))).catch(
        (error) => {
          // Only the fuzzy part needs the embedding model; same-words duplicates still go.
          console.warn(`worker: ${meetingId} embeddings unavailable: ${error.message}`);
          return mergeItems(found);
        },
      );
      const bySpeaker = new Map(
        named.flatMap((s) => [
          [s.label.toLowerCase(), s.id] as const,
          ...(s.displayName ? [[s.displayName.toLowerCase(), s.id] as const] : []),
        ]),
      );
      signal.throwIfAborted();
      await db.transaction(async (tx) => {
        // shortcut: running it again replaces every item; match by quote once status is editable.
        await tx.delete(actionItems).where(eq(actionItems.meetingId, meetingId));
        if (!merged.length) return;
        await tx.insert(actionItems).values(
          merged.map((item) => {
            const speakerId = item.owner ? bySpeaker.get(item.owner.toLowerCase()) : undefined;
            return {
              ...meeting,
              task: item.task,
              ownerSpeakerId: speakerId,
              ownerName: speakerId ? null : item.owner,
              dueDate: item.dueDate,
              priority: item.priority,
              sourceMs: item.timeMs,
              evidenceQuote: item.quote,
            };
          }),
        );
      });
    } catch (error) {
      throw unrecoverable(error);
    }
  };
}
