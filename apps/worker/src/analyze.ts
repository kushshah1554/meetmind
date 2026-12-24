import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  and,
  asc,
  actionItems,
  createDb,
  decisions,
  desc,
  eq,
  meetings,
  processingJobs,
  speakers,
  summaries,
  transcriptSegments,
} from '@meetmind/db';
import { PARTS, type Part } from '@meetmind/shared/queue';
import { z } from 'zod';
import { type Chunk, chunkTranscript } from './chunking.js';
import type { Embedder } from '@meetmind/llm';
import type { Llm } from '@meetmind/llm';
import type { Handler } from './processing.js';
import { CHECK, checkItems } from './check.js';
import { ACTIONS, actionsSchema, ground, type Item, mergeItems } from './actions.js';
import {
  DECISIONS,
  decisionsSchema,
  type Found,
  groundDecisions,
  mergeFound,
} from './decisions.js';
import { clock, parseClock, timeIn } from './times.js';

const MAP = 'summary-map.v1';
const REDUCE = 'summary-reduce.v2';
// Prompts are files, so a change shows up in review and gets a new version number.
const load = (name: string) =>
  readFileSync(new URL(`../prompts/${name}.md`, import.meta.url), 'utf8');
const prompts = {
  [MAP]: load(MAP),
  [REDUCE]: load(REDUCE),
  [ACTIONS]: load(ACTIONS),
  [CHECK]: load(CHECK),
  [DECISIONS]: load(DECISIONS),
};

const SLACK_MS = 60_000;
const mapSchema = (from: number, to: number) => {
  const time = timeIn(from - SLACK_MS, to + SLACK_MS);
  return z.object({
    // The limits are in the schema as well as in the prompt: told only in words, a small model
    // copied the transcript line by line as "key points" until its answer was cut off.
    keyPoints: z.array(z.object({ time, point: z.string() })).max(6),
    topics: z.array(z.object({ time, topic: z.string() })).max(4),
    quotes: z.array(z.object({ time, speaker: z.string().nullable(), quote: z.string() })).max(3),
  });
};
type Notes = z.infer<ReturnType<typeof mapSchema>>;

const reduceSchema = (to: number) =>
  z.object({
    tldr: z.string(),
    // In the schema too: told only in words, a small model listed up to 23.
    topics: z.array(z.object({ title: z.string(), time: timeIn(0, to + SLACK_MS) })).max(8),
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

type Tx = Parameters<Parameters<ReturnType<typeof createDb>['transaction']>[0]>[0];
/** What a part computed, ready to be saved as one new version. */
type Write = (tx: Tx, version: number) => Promise<void>;

const TABLES = { summary: summaries, actions: actionItems, decisions } as const;

/**
 * The analysis, in three independent parts that run side by side. Each saves its own
 * result as a new version when it is finished, and records its own status: one failing
 * leaves the others, and the meeting, usable. With `part` in the job, only that one runs.
 */
export function analyzeStage(deps: {
  db: ReturnType<typeof createDb>;
  llm: Pick<Llm, 'generateStructured'>;
  embed?: Embedder;
  notify?: (meetingId: string) => void;
}): Handler {
  const { db, llm, embed, notify } = deps;

  return async ({ meetingId, workspaceId, part: only }, signal, checkpoint) => {
    const meeting = { workspaceId, meetingId };
    const [rows, named, [row], before] = await Promise.all([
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
      db.select().from(processingJobs).where(eq(processingJobs.meetingId, meetingId)),
    ]);
    // "Friday" in the recording means the Friday after this day.
    const when = (row?.recordedAt ?? row?.createdAt ?? new Date()).toISOString().slice(0, 10);
    const weekday = new Date(when).toLocaleDateString('en-US', {
      weekday: 'long',
      timeZone: 'UTC',
    });
    const names = new Map(named.map((s) => [s.id, s.displayName ?? s.label]));
    const speakerNames = named.flatMap((s) => [s.label, ...(s.displayName ? [s.displayName] : [])]);
    const spoken = rows.map((s) => ({
      ...s,
      speaker: s.speakerId ? (names.get(s.speakerId) ?? null) : null,
    }));
    const chunks = chunkTranscript(spoken);

    // The analyze row's percentage covers all three parts; a single part has no row of its own.
    const total = 3 * chunks.length + 1;
    let steps = 0;
    const tick = async () => {
      steps++;
      if (only) return;
      await db
        .update(processingJobs)
        .set({ progress: Math.round((steps / total) * 100) })
        .where(and(eq(processingJobs.meetingId, meetingId), eq(processingJobs.stage, 'analyze')));
      notify?.(meetingId);
    };

    const setPart = async (
      part: Part,
      values: { status: string; error?: string | null; version?: number },
    ) => {
      await db
        .insert(processingJobs)
        .values({ ...meeting, stage: part, ...values })
        .onConflictDoUpdate({
          target: [processingJobs.meetingId, processingJobs.stage],
          set: values,
        });
      notify?.(meetingId);
    };

    const chunkTimes = (chunk: Chunk) =>
      [chunk.lines[0]!.startMs, chunk.lines.at(-1)!.endMs] as const;
    /** Asks once per chunk, keeping each answer on the job so a retry does not pay twice. */
    const perChunk = async <T>(
      prompt: string,
      ask: (chunk: Chunk) => Promise<T>,
      keyOf: (chunk: Chunk) => string,
      onEach: (answer: T, chunk: Chunk) => void,
    ) => {
      for (const chunk of chunks) {
        const key = `${prompt}:${createHash('sha1').update(keyOf(chunk)).digest('hex')}`;
        let answer = checkpoint.done[key] as T | undefined;
        if (!answer) {
          answer = await ask(chunk);
          await checkpoint.save(key, answer);
        }
        onEach(answer, chunk);
        await tick();
      }
    };
    const fuzzy = embed && ((texts: string[]) => embed(texts, signal));
    // Only the fuzzy part needs the embedding model; same-words duplicates still go.
    const orSameWords = <T>(merge: (embedder?: typeof fuzzy) => Promise<T>) =>
      merge(fuzzy).catch((error) => {
        console.warn(`worker: ${meetingId} embeddings unavailable: ${error.message}`);
        return merge();
      });

    const summary = async (): Promise<Write> => {
      const save =
        (
          content: { tldr: string; topics: { title: string; timeMs: number }[]; overview: string },
          promptVersion: string,
          callId: string | null,
        ): Write =>
        async (tx, version) => {
          await tx
            .insert(summaries)
            .values({ ...meeting, llmCallId: callId, promptVersion, content, version });
        };
      if (!chunks.length) {
        await tick();
        return save(
          { tldr: 'No speech was found in this recording.', topics: [], overview: '' },
          'none',
          null,
        );
      }
      // Map: notes on each chunk, one at a time (a local model cannot do two at once).
      const parts: { chunk: Chunk; notes: Notes }[] = [];
      await perChunk(
        MAP,
        async (chunk) => {
          const { data } = await llm.generateStructured('extract', {
            ...meeting,
            promptVersion: MAP,
            system: prompts[MAP],
            prompt: `<transcript>\n${chunk.text}\n</transcript>`,
            schema: mapSchema(...chunkTimes(chunk)),
            signal,
            patient: true,
          });
          return data;
        },
        (chunk) => chunk.text,
        (notes, chunk) => parts.push({ chunk, notes }),
      );

      // Reduce: one summary from all the notes.
      const end = chunks.at(-1)!.lines.at(-1)!.endMs;
      const { data, callId } = await llm.generateStructured('summary', {
        ...meeting,
        promptVersion: REDUCE,
        system: prompts[REDUCE],
        prompt: `<notes>\n${renderNotes(parts)}\n</notes>`,
        schema: reduceSchema(end),
        signal,
        patient: true,
      });
      await tick();
      return save(
        {
          tldr: data.tldr,
          topics: data.topics.map((t) => ({ title: t.title, timeMs: parseClock(t.time)! })),
          overview: data.overview,
        },
        `${MAP}+${REDUCE}`,
        callId,
      );
    };

    const actions = async (): Promise<Write> => {
      const found: Item[] = [];
      await perChunk(
        ACTIONS,
        async (chunk) => {
          const { data } = await llm.generateStructured('extract', {
            ...meeting,
            promptVersion: ACTIONS,
            system: prompts[ACTIONS],
            prompt: `Meeting date: ${weekday} ${when}\n\n<transcript>\n${chunk.text}\n</transcript>`,
            schema: actionsSchema(...chunkTimes(chunk), when),
            signal,
            patient: true,
          });
          return data.items;
        },
        (chunk) => when + chunk.text,
        (items, chunk) => found.push(...ground(items, chunk.lines, speakerNames, when)),
      );
      // Items the transcript does not back up are kept, flagged unverified and not shown,
      // so the share the check removes can be counted later.
      const bad = found.filter((i) => !i.verified);
      if (bad.length)
        console.warn(
          `worker: ${meetingId} unverified: ${bad.length} of ${found.length} action items`,
        );
      const distinct = await orSameWords((e) =>
        mergeItems(
          found.filter((i) => i.verified),
          e,
        ),
      );
      const checked = await checkItems(distinct, spoken, async (prompt, schema) => {
        const { data } = await llm.generateStructured('extract', {
          ...meeting,
          promptVersion: CHECK,
          system: prompts[CHECK],
          prompt,
          schema,
          signal,
          patient: true,
        });
        return data;
      }).catch((error) => {
        signal.throwIfAborted();
        // Unchecked items are worth more than none.
        console.warn(`worker: ${meetingId} action items not checked: ${error.message}`);
        return distinct;
      });
      const merged = [...checked, ...bad];
      const bySpeaker = new Map(
        named.flatMap((s) => [
          [s.label.toLowerCase(), s.id] as const,
          ...(s.displayName ? [[s.displayName.toLowerCase(), s.id] as const] : []),
        ]),
      );
      return async (tx, version) => {
        if (!merged.length) return;
        await tx.insert(actionItems).values(
          merged.map((item) => {
            const speakerId = item.owner ? bySpeaker.get(item.owner.toLowerCase()) : undefined;
            return {
              ...meeting,
              version,
              task: item.task,
              ownerSpeakerId: speakerId,
              ownerName: speakerId ? null : item.owner,
              dueDate: item.dueDate,
              priority: item.priority,
              sourceMs: item.timeMs,
              evidenceQuote: item.quote,
              verified: item.verified,
            };
          }),
        );
      };
    };

    const decided = async (): Promise<Write> => {
      const found: Found[] = [];
      await perChunk(
        DECISIONS,
        async (chunk) => {
          const { data } = await llm.generateStructured('extract', {
            ...meeting,
            promptVersion: DECISIONS,
            system: prompts[DECISIONS],
            prompt: `<transcript>\n${chunk.text}\n</transcript>`,
            schema: decisionsSchema(...chunkTimes(chunk)),
            signal,
            patient: true,
          });
          return data;
        },
        (chunk) => chunk.text,
        (out, chunk) => found.push(...groundDecisions(out, chunk.lines, speakerNames)),
      );
      const bad = found.filter((i) => !i.verified);
      if (bad.length)
        console.warn(
          `worker: ${meetingId} unverified: ${bad.length} of ${found.length} decisions and questions`,
        );
      const merged = [
        ...(await orSameWords((e) =>
          mergeFound(
            found.filter((i) => i.verified),
            e,
          ),
        )),
        ...bad,
      ];
      return async (tx, version) => {
        if (!merged.length) return;
        await tx.insert(decisions).values(
          merged.map((d) => ({
            ...meeting,
            version,
            kind: d.kind,
            text: d.text,
            decidedBy: d.decidedBy,
            sourceMs: d.timeMs,
            evidenceQuote: d.quote,
            verified: d.verified,
          })),
        );
      };
    };

    const work = { summary, actions, decisions: decided };
    const run = async (part: Part) => {
      // After a crash the job runs again: what finished is kept, not done twice.
      if (!only && before.some((r) => r.stage === part && r.status === 'completed')) {
        steps += part === 'summary' ? chunks.length + 1 : chunks.length;
        return;
      }
      try {
        await setPart(part, { status: 'active', error: null });
        const write = await work[part]();
        signal.throwIfAborted();
        const table = TABLES[part];
        const version = await db.transaction(async (tx) => {
          const [last] = await tx
            .select({ version: table.version })
            .from(table)
            .where(eq(table.meetingId, meetingId))
            .orderBy(desc(table.version))
            .limit(1);
          const next = (last?.version ?? 0) + 1;
          await write(tx, next);
          return next;
        });
        await setPart(part, { status: 'completed', error: null, version });
      } catch (error) {
        // A timeout fails the job, to be tried again; anything else is this part's alone.
        if (signal.aborted) throw error;
        console.warn(`worker: ${meetingId} ${part} failed: ${(error as Error).message}`);
        await setPart(part, { status: 'failed', error: (error as Error).message.slice(0, 1000) });
      }
    };
    await Promise.all(PARTS.filter((p) => !only || p === only).map(run));
  };
}
