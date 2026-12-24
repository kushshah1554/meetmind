import {
  and,
  desc,
  eq,
  gte,
  inArray,
  lt,
  meetings,
  or,
  retrievalChunks,
  speakers,
  sql,
  transcriptSegments,
  type createDb,
} from '@meetmind/db';
import { EMBED_MODEL, type searchQuerySchema } from '@meetmind/shared';
import type { z } from 'zod';
import { noCache, type Cache } from '../services/cache.js';
import type { Filters } from '../services/filters.js';
import type { Rerank } from '../services/rerank.js';
import { fuse } from '../services/rrf.js';
import { forWorkspace } from './scope.js';

// Control characters mark the matches, because no transcript contains them.
const START = '\u0002';
const STOP = '\u0003';
const HEADLINE = `StartSel=${START}, StopSel=${STOP}, MaxFragments=2, MaxWords=30, MinWords=10`;

const pieces = (headline: string) =>
  headline.split(START).flatMap((part, i) => {
    const [first = '', rest] = part.split(STOP);
    const found =
      i === 0
        ? [{ text: first, match: false }]
        : [
            { text: first, match: true },
            { text: rest ?? '', match: false },
          ];
    return found.filter((piece) => piece.text);
  });

/** How many results each search contributes to a fused list. */
const CANDIDATES = 30;
/** How many fused results the reranker reads, and how many of them a question keeps. */
const RERANKED = 20;
const KEPT = 6;
/** Short, because a meeting indexed again is missing from a cached ranking until it ends. */
const RESULTS_SECONDS = 30;

type Search = z.output<typeof searchQuerySchema> & {
  kinds?: ('transcript' | 'decision' | 'action')[];
  /** Keeps what any of them said or owns, or what names them. */
  people?: string[];
};

export function searchRepository(
  db: ReturnType<typeof createDb>,
  embed: (query: string) => Promise<number[]>,
  {
    cache = noCache,
    rerank,
    onRerankError,
  }: { cache?: Cache; rerank?: Rerank; onRerankError?: (error: unknown) => void } = {},
) {
  const tsquery = (q: string) => sql`websearch_to_tsquery('english', ${q})`;
  const filters = (
    workspaceId: string,
    { from, to, speaker, meetingId, kinds, people }: Search,
  ) => [
    forWorkspace(workspaceId)(retrievalChunks),
    kinds ? inArray(retrievalChunks.kind, kinds) : undefined,
    people?.length
      ? or(
          ...people.flatMap((person) => [
            sql`exists (select 1 from unnest(${retrievalChunks.speakers}) as name where lower(name) = lower(${person}))`,
            // As a whole word: "Ram" is not in "parameter".
            sql`${retrievalChunks.text} ~* ${`(?<![[:alnum:]])${person.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![[:alnum:]])`}`,
          ]),
        )
      : undefined,
    from ? sql`${retrievalChunks.meetingDate} >= ${from}` : undefined,
    to ? sql`${retrievalChunks.meetingDate} <= ${to}` : undefined,
    meetingId ? eq(retrievalChunks.meetingId, meetingId) : undefined,
    speaker
      ? sql`exists (select 1 from unnest(${retrievalChunks.speakers}) as name where lower(name) = lower(${speaker}))`
      : undefined,
  ];

  async function byKeyword(
    workspaceId: string,
    search: Search,
    limit: number,
    offset = 0,
    query = tsquery(search.q),
  ) {
    const rows = await db
      .select({ id: retrievalChunks.id })
      .from(retrievalChunks)
      .where(and(...filters(workspaceId, search), sql`${retrievalChunks.searchText} @@ ${query}`))
      .orderBy(
        desc(sql`ts_rank_cd(${retrievalChunks.searchText}, ${query})`),
        desc(retrievalChunks.meetingDate),
        // Without a last tie-breaker, pages could repeat or skip rows.
        retrievalChunks.id,
      )
      .limit(limit)
      .offset(offset);
    return rows.map((row) => row.id);
  }

  async function byMeaning(workspaceId: string, search: Search) {
    const vector = JSON.stringify(await embed(search.q));
    return db.transaction(async (tx) => {
      // Otherwise the filters thin out the index's nearest 40, maybe to nothing.
      await tx.execute(sql`set local hnsw.iterative_scan = strict_order`);
      const rows = await tx
        .select({ id: retrievalChunks.id })
        .from(retrievalChunks)
        .where(
          and(...filters(workspaceId, search), eq(retrievalChunks.embeddingModel, EMBED_MODEL)),
        )
        .orderBy(sql`${retrievalChunks.embedding} <=> ${vector}::vector`)
        .limit(CANDIDATES);
      return rows.map((row) => row.id);
    });
  }

  /** The rows for these ids, in the order given, with highlighted snippets. */
  async function load(workspaceId: string, ids: string[], q: string) {
    if (!ids.length) return [];
    const rows = await db
      .select({
        id: retrievalChunks.id,
        meetingId: retrievalChunks.meetingId,
        title: meetings.title,
        meetingDate: retrievalChunks.meetingDate,
        kind: retrievalChunks.kind,
        startMs: retrievalChunks.startMs,
        endMs: retrievalChunks.endMs,
        speakers: retrievalChunks.speakers,
        headline: sql<string>`ts_headline('english', ${retrievalChunks.text}, ${tsquery(q)}, ${HEADLINE})`,
      })
      .from(retrievalChunks)
      .innerJoin(meetings, eq(meetings.id, retrievalChunks.meetingId))
      .where(forWorkspace(workspaceId)(retrievalChunks, inArray(retrievalChunks.id, ids)));
    const found = new Map(rows.map((row) => [row.id, row]));
    // A row can be gone if its meeting was indexed again in between.
    return ids.flatMap((id) => {
      const row = found.get(id);
      if (!row) return [];
      const { headline, ...rest } = row;
      return [{ ...rest, snippet: pieces(headline) }];
    });
  }

  /** What was said in each transcript chunk, line by line, by chunk id. */
  async function linesOf(workspaceId: string, ids: string[]) {
    const rows = await db
      .select({
        id: retrievalChunks.id,
        startMs: transcriptSegments.startMs,
        text: transcriptSegments.text,
        speaker: sql<string | null>`coalesce(${speakers.displayName}, ${speakers.label})`,
      })
      .from(retrievalChunks)
      .innerJoin(
        transcriptSegments,
        and(
          eq(transcriptSegments.meetingId, retrievalChunks.meetingId),
          gte(transcriptSegments.startMs, retrievalChunks.startMs),
          lt(transcriptSegments.startMs, retrievalChunks.endMs),
        ),
      )
      .leftJoin(speakers, eq(speakers.id, transcriptSegments.speakerId))
      .where(
        forWorkspace(workspaceId)(
          retrievalChunks,
          inArray(retrievalChunks.id, ids),
          eq(retrievalChunks.kind, 'transcript'),
        ),
      )
      .orderBy(transcriptSegments.startMs, transcriptSegments.id);
    const lines = new Map<string, { startMs: number; text: string }[]>();
    for (const { id, startMs, text, speaker } of rows) {
      // One line each: a line break would leave the rest without a label to cite.
      const line = (speaker ? `${speaker}: ${text}` : text).replace(/\s+/g, ' ').trim();
      lines.set(id, [...(lines.get(id) ?? []), { startMs, text: line }]);
    }
    return lines;
  }

  /** The first results in the order the reranker puts them; the rest stay where they were. */
  async function reordered(workspaceId: string, q: string, ids: string[], score: Rerank) {
    const rows = await db
      .select({ id: retrievalChunks.id, text: retrievalChunks.text })
      .from(retrievalChunks)
      .where(
        forWorkspace(workspaceId)(
          retrievalChunks,
          inArray(retrievalChunks.id, ids.slice(0, RERANKED)),
        ),
      );
    if (!rows.length) return ids;
    const scores = await score(
      q,
      rows.map((row) => row.text),
    );
    const head = rows
      .map((row, i) => ({ id: row.id, score: scores[i]! }))
      .sort((a, b) => b.score - a.score)
      .map((row) => row.id);
    return [...head, ...ids.slice(RERANKED)];
  }

  /**
   * Both searches at once, fused and maybe reranked. Without the vector half, `onDegraded`
   * is told why. Only ids are cached, so what is shown is always read fresh.
   */
  async function hybrid(
    workspaceId: string,
    search: Search,
    onDegraded: (error: unknown) => void,
    words?: ReturnType<typeof tsquery>,
  ) {
    const { q, from, to, speaker, meetingId, kinds, people } = search;
    // The workspace is part of the key: one must never be given another's results.
    const key = [workspaceId, q, from, to, speaker, meetingId, kinds, people];
    const { ids } = await cache(
      ['hybrid', ...key, Boolean(words), Boolean(rerank)],
      RESULTS_SECONDS,
      async () => {
        let whole = true;
        const lists = await Promise.all([
          byMeaning(workspaceId, search).catch((error) => {
            whole = false;
            onDegraded(error);
            return [];
          }),
          byKeyword(workspaceId, search, CANDIDATES, 0, words),
        ]);
        let ids = fuse(...lists);
        if (rerank) {
          ids = await reordered(workspaceId, q, ids, rerank).catch((error) => {
            whole = false;
            onRerankError?.(error);
            return ids;
          });
        }
        return { ids, whole };
      },
      // A result made without one of its parts is not worth repeating.
      (result) => result.whole,
    );
    return ids;
  }

  const anyWord = (question: string) =>
    sql`replace(plainto_tsquery('english', ${question})::text, '&', '|')::tsquery`;

  return {
    /** Everyone who has spoken or owns something in the workspace. */
    async people(workspaceId: string) {
      const { rows } = await db.execute<{ name: string }>(
        sql`select distinct unnest(${retrievalChunks.speakers}) as name from ${retrievalChunks}
          where ${forWorkspace(workspaceId)(retrievalChunks)} order by name`,
      );
      return rows.map((row) => row.name);
    },

    /** The excerpts of all meetings that a question is best answered from. */
    async across(
      workspaceId: string,
      question: string,
      { from, to, people, tasksOnly }: Filters,
      onDegraded: (error: unknown) => void,
    ) {
      const base: Search = {
        q: question,
        from,
        to,
        people,
        // Never the summaries: only what can be traced to a moment is cited.
        kinds: tasksOnly ? ['action'] : ['transcript', 'decision', 'action'],
        mode: 'hybrid',
        page: 1,
        // A list of commitments is never cut short for the reranker's sake.
        limit: rerank && !tasksOnly ? KEPT : 16,
      };
      let ids = await hybrid(workspaceId, base, onDegraded, anyWord(question));
      ids = ids.slice(0, base.limit);
      // The extraction misses things, so what was said is read after what was extracted.
      if (tasksOnly) {
        const all = { ...base, kinds: ['transcript' as const] };
        const said = await hybrid(workspaceId, all, onDegraded, anyWord(question));
        ids = [...ids, ...said.slice(0, KEPT)];
      }
      if (!ids.length) return [];
      const lines = await linesOf(workspaceId, ids);
      const rows = await db
        .select({
          id: retrievalChunks.id,
          meetingId: retrievalChunks.meetingId,
          title: meetings.title,
          meetingDate: retrievalChunks.meetingDate,
          text: retrievalChunks.text,
          startMs: retrievalChunks.startMs,
          endMs: retrievalChunks.endMs,
          speakers: retrievalChunks.speakers,
          kind: retrievalChunks.kind,
        })
        .from(retrievalChunks)
        .innerJoin(meetings, eq(meetings.id, retrievalChunks.meetingId))
        .where(forWorkspace(workspaceId)(retrievalChunks, inArray(retrievalChunks.id, ids)));
      const found = new Map(rows.map((row) => [row.id, row]));
      return ids.flatMap((id) => {
        const row = found.get(id);
        if (!row) return [];
        const { meetingId, title, meetingDate, text, startMs, endMs, speakers, kind } = row;
        const said = lines.get(id);
        return [
          { meetingId, title, meetingDate, text, startMs, endMs, speakers, kind, lines: said },
        ];
      });
    },

    /**
     * The transcript excerpts of one meeting that a question is best answered from. Any
     * word of the question may match: asking for all of them would match nothing.
     */
    async excerpts(
      workspaceId: string,
      meetingId: string,
      question: string,
      onDegraded: (error: unknown) => void,
    ) {
      // Only what was said can be cited, so the summary and items are left out.
      const search: Search = {
        q: question,
        meetingId,
        kinds: ['transcript'],
        mode: 'hybrid',
        page: 1,
        limit: rerank ? KEPT : 8,
      };
      const ids = await hybrid(workspaceId, search, onDegraded, anyWord(question));
      if (!ids.length) return [];
      const lines = await linesOf(workspaceId, ids);
      const rows = await db
        .select({
          id: retrievalChunks.id,
          text: retrievalChunks.text,
          startMs: retrievalChunks.startMs,
          speakers: retrievalChunks.speakers,
        })
        .from(retrievalChunks)
        .where(forWorkspace(workspaceId)(retrievalChunks, inArray(retrievalChunks.id, ids)));
      const found = new Map(rows.map((row) => [row.id, row]));
      return ids
        .flatMap((id) => found.get(id) ?? [])
        .slice(0, search.limit)
        .map(({ id, text, startMs, speakers }) => ({
          text,
          startMs,
          speakers,
          lines: lines.get(id),
        }));
    },

    /** `onDegraded` is told why a hybrid search had to do without the vector half. */
    async search(workspaceId: string, search: Search, onDegraded: (error: unknown) => void) {
      const { mode, q, page, limit } = search;
      const offset = (page - 1) * limit;
      let degraded = false;
      let ids: string[];
      // One extra id says whether there is another page.
      if (mode === 'keyword') {
        ids = await byKeyword(workspaceId, search, limit + 1, offset);
      } else {
        const fused =
          mode === 'vector'
            ? await byMeaning(workspaceId, search)
            : await hybrid(workspaceId, search, (error) => {
                degraded = true;
                onDegraded(error);
              });
        ids = fused.slice(offset, offset + limit + 1);
      }
      return {
        items: await load(workspaceId, ids.slice(0, limit), q),
        hasMore: ids.length > limit,
        degraded,
      };
    },
  };
}

export type SearchRepository = ReturnType<typeof searchRepository>;
