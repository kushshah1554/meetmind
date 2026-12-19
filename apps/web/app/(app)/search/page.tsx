'use client';

import {
  meetingAudioSchema,
  meetingListSchema,
  SEARCH_MODES,
  searchResultsSchema,
} from '@meetmind/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { EmptyState } from '@/components/empty-state';
import { clock } from '@/components/evidence';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { apiGet } from '@/lib/api';

const MODE_NAMES = { hybrid: 'Words and meaning', keyword: 'Words only', vector: 'Meaning only' };
const KIND_NAMES = {
  transcript: 'Transcript',
  summary: 'Summary',
  decision: 'Decision',
  action: 'Action item',
};
const SELECT = 'h-8 rounded-lg border border-input bg-background px-2 text-sm';

type Playing = { resultId: string; meetingId: string; startMs: number; clicks: number };

function Player({ meetingId, startMs }: { meetingId: string; startMs: number }) {
  const { data, isError } = useQuery({
    queryKey: ['audio', meetingId],
    queryFn: () => apiGet(`/meetings/${meetingId}/audio`, meetingAudioSchema),
    staleTime: Infinity, // a new link would restart the player
  });
  if (isError) return <p role="alert">Could not load the audio.</p>;
  if (!data) return <p role="status">Loading audio…</p>;
  // `#t=` makes the browser start there.
  return <audio src={`${data.url}#t=${startMs / 1000}`} controls autoPlay className="w-full" />;
}

export default function SearchPage() {
  const [query, setQuery] = useState(''); // what was last submitted, as a query string
  const [page, setPage] = useState(1);
  const [playing, setPlaying] = useState<Playing>();
  const meetings = useQuery({
    queryKey: ['meetings'],
    queryFn: () => apiGet('/meetings', meetingListSchema),
  });
  const { data, isFetching, isError } = useQuery({
    queryKey: ['search', query, page],
    queryFn: () => apiGet(`/search?${query}&page=${page}`, searchResultsSchema),
    enabled: query !== '',
  });
  // Grouped by meeting, in the order of each meeting's best result.
  const groups = new Map<string, NonNullable<typeof data>['items']>();
  for (const item of data?.items ?? []) {
    groups.set(item.meetingId, [...(groups.get(item.meetingId) ?? []), item]);
  }

  return (
    <>
      <h1 className="mb-4 text-2xl font-semibold">Search</h1>
      <form
        role="search"
        className="mb-6 space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          const params = new URLSearchParams();
          for (const [name, value] of new FormData(event.currentTarget)) {
            if (String(value).trim()) params.set(name, String(value).trim());
          }
          if (!params.has('q')) return;
          setQuery(params.toString());
          setPage(1);
          setPlaying(undefined);
        }}
      >
        <div className="flex gap-2">
          <Input
            type="search"
            name="q"
            required
            maxLength={200}
            aria-label="Search meetings"
            placeholder='Budget concerns, "Kathmandu office", INV-2041'
          />
          <Button type="submit">Search</Button>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <label className="flex items-center gap-2">
            From
            <Input type="date" name="from" className="w-40" />
          </label>
          <label className="flex items-center gap-2">
            To
            <Input type="date" name="to" className="w-40" />
          </label>
          <Input
            name="speaker"
            maxLength={100}
            aria-label="Speaker"
            placeholder="Speaker"
            className="w-40"
          />
          <select name="meetingId" aria-label="Meeting" className={`${SELECT} max-w-52`}>
            <option value="">All meetings</option>
            {meetings.data?.items.map((m) => (
              <option key={m.id} value={m.id}>
                {m.title}
              </option>
            ))}
          </select>
          <select name="mode" aria-label="Match" className={SELECT}>
            {SEARCH_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {MODE_NAMES[mode]}
              </option>
            ))}
          </select>
        </div>
      </form>

      {isFetching && <p role="status">Searching…</p>}
      {isError && <p role="alert">Search failed. Try again.</p>}
      {data?.degraded && (
        <p className="mb-4 text-sm text-muted-foreground">
          Search by meaning is unavailable, so these match words only.
        </p>
      )}
      {data && data.items.length === 0 && (
        <EmptyState title="Nothing found">Try other words or fewer filters.</EmptyState>
      )}
      {[...groups].map(([meetingId, items]) => (
        <section key={meetingId} className="mb-6 space-y-2">
          <h2 className="font-semibold">
            <Link href={`/meetings/${meetingId}`} className="hover:underline">
              {items[0]!.title}
            </Link>
            <span className="ml-2 text-sm font-normal text-muted-foreground">
              {items[0]!.meetingDate}
            </span>
          </h2>
          <ul className="space-y-2">
            {items.map((item) => (
              <li key={item.id} className="space-y-2 rounded-md border px-3 py-2 text-sm">
                <div className="flex items-center gap-3">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      setPlaying({
                        resultId: item.id,
                        meetingId,
                        startMs: item.startMs,
                        clicks: (playing?.clicks ?? 0) + 1,
                      })
                    }
                  >
                    Play {clock(item.startMs)}
                  </Button>
                  <span className="text-muted-foreground">{KIND_NAMES[item.kind]}</span>
                </div>
                <p className="whitespace-pre-line">
                  {item.snippet.map((piece, i) =>
                    piece.match ? <mark key={i}>{piece.text}</mark> : piece.text,
                  )}
                </p>
                {playing?.resultId === item.id && (
                  <Player key={playing.clicks} meetingId={meetingId} startMs={item.startMs} />
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {data && (page > 1 || data.hasMore) && (
        <nav aria-label="Pages" className="flex items-center gap-3 text-sm">
          <Button variant="outline" disabled={page === 1} onClick={() => setPage(page - 1)}>
            Previous
          </Button>
          Page {page}
          <Button variant="outline" disabled={!data.hasMore} onClick={() => setPage(page + 1)}>
            Next
          </Button>
        </nav>
      )}
    </>
  );
}
