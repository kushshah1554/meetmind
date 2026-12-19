import { and, desc, eq, meetings, retrievalChunks, sql, type createDb } from '@meetmind/db';
import type { searchQuerySchema } from '@meetmind/shared';
import type { z } from 'zod';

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

export const searchRepository = (db: ReturnType<typeof createDb>) => ({
  async keyword(workspaceId: string, search: z.output<typeof searchQuerySchema>) {
    const { q, from, to, speaker, meetingId, page, limit } = search;
    const query = sql`websearch_to_tsquery('english', ${q})`;
    const rows = await db
      .select({
        meetingId: retrievalChunks.meetingId,
        title: meetings.title,
        meetingDate: retrievalChunks.meetingDate,
        kind: retrievalChunks.kind,
        startMs: retrievalChunks.startMs,
        endMs: retrievalChunks.endMs,
        speakers: retrievalChunks.speakers,
        headline: sql<string>`ts_headline('english', ${retrievalChunks.text}, ${query}, ${HEADLINE})`,
      })
      .from(retrievalChunks)
      .innerJoin(meetings, eq(meetings.id, retrievalChunks.meetingId))
      .where(
        and(
          eq(retrievalChunks.workspaceId, workspaceId),
          sql`${retrievalChunks.searchText} @@ ${query}`,
          from ? sql`${retrievalChunks.meetingDate} >= ${from}` : undefined,
          to ? sql`${retrievalChunks.meetingDate} <= ${to}` : undefined,
          meetingId ? eq(retrievalChunks.meetingId, meetingId) : undefined,
          speaker
            ? sql`exists (select 1 from unnest(${retrievalChunks.speakers}) as name where lower(name) = lower(${speaker}))`
            : undefined,
        ),
      )
      .orderBy(
        desc(sql`ts_rank_cd(${retrievalChunks.searchText}, ${query})`),
        desc(retrievalChunks.meetingDate),
        // Without a last tie-breaker, pages could repeat or skip rows.
        retrievalChunks.id,
      )
      // One extra row says whether there is another page.
      .limit(limit + 1)
      .offset((page - 1) * limit);
    return {
      items: rows.slice(0, limit).map(({ headline, ...row }) => ({
        ...row,
        snippet: pieces(headline),
      })),
      hasMore: rows.length > limit,
    };
  },
});

export type SearchRepository = ReturnType<typeof searchRepository>;
