import {
  and,
  desc,
  eq,
  inArray,
  meetings,
  retrievalChunks,
  sql,
  type createDb,
} from '@meetmind/db';
import { EMBED_MODEL, type searchQuerySchema } from '@meetmind/shared';
import type { z } from 'zod';
import { fuse } from '../services/rrf.js';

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

type Search = z.output<typeof searchQuerySchema>;

export function searchRepository(
  db: ReturnType<typeof createDb>,
  embed: (query: string) => Promise<number[]>,
) {
  const tsquery = (q: string) => sql`websearch_to_tsquery('english', ${q})`;
  const filters = (workspaceId: string, { from, to, speaker, meetingId }: Search) => [
    eq(retrievalChunks.workspaceId, workspaceId),
    from ? sql`${retrievalChunks.meetingDate} >= ${from}` : undefined,
    to ? sql`${retrievalChunks.meetingDate} <= ${to}` : undefined,
    meetingId ? eq(retrievalChunks.meetingId, meetingId) : undefined,
    speaker
      ? sql`exists (select 1 from unnest(${retrievalChunks.speakers}) as name where lower(name) = lower(${speaker}))`
      : undefined,
  ];

  async function byKeyword(workspaceId: string, search: Search, limit: number, offset = 0) {
    const query = tsquery(search.q);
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
  async function load(ids: string[], q: string) {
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
      .where(inArray(retrievalChunks.id, ids));
    const found = new Map(rows.map((row) => [row.id, row]));
    // A row can be gone if its meeting was indexed again in between.
    return ids.flatMap((id) => {
      const row = found.get(id);
      if (!row) return [];
      const { headline, ...rest } = row;
      return [{ ...rest, snippet: pieces(headline) }];
    });
  }

  return {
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
        const meaning = byMeaning(workspaceId, search);
        const lists = await Promise.all([
          mode === 'vector'
            ? meaning
            : meaning.catch((error) => {
                degraded = true;
                onDegraded(error);
                return [];
              }),
          mode === 'vector' ? [] : byKeyword(workspaceId, search, CANDIDATES),
        ]);
        ids = fuse(...lists).slice(offset, offset + limit + 1);
      }
      return {
        items: await load(ids.slice(0, limit), q),
        hasMore: ids.length > limit,
        degraded,
      };
    },
  };
}

export type SearchRepository = ReturnType<typeof searchRepository>;
