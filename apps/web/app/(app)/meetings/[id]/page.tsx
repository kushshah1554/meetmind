'use client';

import {
  meetingAudioSchema,
  meetingProgressSchema,
  transcriptViewSchema,
  type MeetingProgress,
} from '@meetmind/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { AudioPlayer } from '@/components/audio-player';
import { EmptyState } from '@/components/empty-state';
import { StageStepper } from '@/components/stage-stepper';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { apiGet } from '@/lib/api';
import { cn } from '@/lib/utils';

// 3723000 -> "1:02:03"
const clock = (ms: number) =>
  new Date(ms)
    .toISOString()
    .slice(11, 19)
    .replace(/^00:0?|^0/, '');

/** The quote an item came from, with its time as a link into the audio. */
function Evidence({
  item,
  seek,
}: {
  item: { timeMs: number | null; quote: string | null };
  seek: (ms: number) => void;
}) {
  if (!item.quote) return null;
  return (
    <p className="text-muted-foreground">
      {item.timeMs !== null && (
        <button type="button" className="mr-2 hover:underline" onClick={() => seek(item.timeMs!)}>
          {clock(item.timeMs)}
        </button>
      )}
      “{item.quote}”
    </p>
  );
}

const PART_TITLES = {
  summary: 'Summary',
  actions: 'Action items',
  decisions: 'Decisions',
};

export default function MeetingPage() {
  const { id } = useParams<{ id: string }>();
  const client = useQueryClient();
  const queryKey = ['transcript', id];
  const { data, isPending, isError } = useQuery({
    queryKey,
    queryFn: () => apiGet(`/meetings/${encodeURIComponent(id)}/transcript`, transcriptViewSchema),
    // The progress stream is closed once the meeting is ready, so a part run again is polled.
    refetchInterval: (query) =>
      query.state.data?.parts.some((p) => p.status === 'active' || p.status === 'waiting') &&
      query.state.data.status === 'ready'
        ? 3000
        : false,
  });
  const [progress, setProgress] = useState<MeetingProgress>();
  useEffect(() => {
    // EventSource reconnects by itself, and each connection starts with the current state.
    const source = new EventSource(`/api/meetings/${encodeURIComponent(id)}/events`);
    let seen = '';
    source.onmessage = (event) => {
      const next = meetingProgressSchema.parse(JSON.parse(event.data));
      setProgress(next);
      // A finished stage may have saved a transcript.
      const finished = next.stages.filter((s) => s.status === 'completed').length;
      if (seen !== (seen = `${next.status} ${finished}`)) {
        void client.invalidateQueries({ queryKey: ['transcript', id] });
      }
      if (next.status === 'ready' || next.status === 'failed') source.close();
    };
    return () => source.close();
  }, [id, client]);

  const audio = useQuery({
    queryKey: ['audio', id],
    queryFn: () => apiGet(`/meetings/${encodeURIComponent(id)}/audio`, meetingAudioSchema),
    enabled:
      progress?.status === 'ready' ||
      progress?.stages.some((s) => s.stage === 'media' && s.status === 'completed') === true,
    staleTime: Infinity, // a new link would restart the player
  });
  const player = useRef<HTMLAudioElement>(null);
  const [playingId, setPlayingId] = useState<string>();

  function seek(ms: number) {
    if (!player.current) return;
    // A hair past the start, so rounding cannot highlight the line before.
    player.current.currentTime = (ms + 1) / 1000;
    void player.current.play();
  }

  const rename = useMutation({
    mutationFn: async ({ speakerId, name }: { speakerId: string; name: string }) => {
      const response = await fetch(
        `/api/meetings/${encodeURIComponent(id)}/speakers/${speakerId}`,
        {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name }),
        },
      );
      if (!response.ok) throw new Error(`Rename failed with ${response.status}`);
    },
    onSuccess: () => client.invalidateQueries({ queryKey }),
  });

  const regenerate = useMutation({
    mutationFn: async (part: string) => {
      const response = await fetch(
        `/api/meetings/${encodeURIComponent(id)}/parts/${part}/regenerate`,
        { method: 'POST' },
      );
      if (!response.ok) throw new Error(`Could not start it (${response.status})`);
    },
    onSettled: () => client.invalidateQueries({ queryKey }),
  });

  if (isPending) return <p role="status">Loading transcript…</p>;
  if (isError) return <p role="alert">Could not load this meeting.</p>;
  const names = new Map(data.speakers.map((s) => [s.id, s.name ?? s.label]));

  return (
    <>
      <h1 className="mb-4 text-2xl font-semibold">{data.title}</h1>
      {progress && <StageStepper {...progress} />}
      {audio.data && (
        <div className="sticky top-0 z-10 mb-6 bg-background py-2">
          <AudioPlayer
            {...audio.data}
            audioRef={player}
            onTime={(ms) => setPlayingId(data.segments.findLast((s) => s.startMs <= ms)?.id)}
          />
        </div>
      )}
      {data.speakersFailed && (
        <p className="mb-4 text-sm text-muted-foreground">
          Speakers could not be identified, so the transcript has no names.
        </p>
      )}
      {data.status === 'ready' && (
        <section aria-label="Analysis" className="mb-4 flex flex-wrap gap-x-6 gap-y-1 text-sm">
          {data.parts.map(({ part, status }) => {
            const running = status === 'active' || status === 'waiting';
            return (
              <span key={part} className="flex items-center gap-2">
                {PART_TITLES[part]}
                {running && <span className="text-muted-foreground">running…</span>}
                {status === 'failed' && <span className="text-destructive">failed</span>}
                {!running && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={regenerate.isPending}
                    onClick={() => regenerate.mutate(part)}
                  >
                    {status === 'failed' ? 'Retry' : 'Regenerate'}
                  </Button>
                )}
              </span>
            );
          })}
          {regenerate.isError && (
            <span role="alert" className="text-destructive">
              {regenerate.error.message}
            </span>
          )}
        </section>
      )}
      {data.summary && (
        <section aria-label="Summary" className="mb-6 space-y-3">
          <p className="text-lg">{data.summary.tldr}</p>
          {data.summary.topics.length > 0 && (
            <ul className="space-y-1 text-sm">
              {data.summary.topics.map((topic) => (
                <li key={`${topic.timeMs}${topic.title}`}>
                  <button
                    type="button"
                    className="hover:underline"
                    onClick={() => seek(topic.timeMs)}
                  >
                    <span className="mr-3 text-muted-foreground">{clock(topic.timeMs)}</span>
                    {topic.title}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="whitespace-pre-line text-sm text-muted-foreground">
            {data.summary.overview}
          </p>
        </section>
      )}
      {data.actionItems.length > 0 && (
        <section aria-label="Action items" className="mb-6 space-y-2">
          <h2 className="font-semibold">Action items</h2>
          <ul className="space-y-2 text-sm">
            {data.actionItems.map((item) => {
              const owner = item.ownerSpeakerId ? names.get(item.ownerSpeakerId) : item.ownerName;
              return (
                <li key={item.id} className="rounded-md border px-3 py-2">
                  <p>
                    <strong>{item.task}</strong>
                    <span className="ml-2 text-muted-foreground">
                      {[owner ?? 'No owner', item.dueDate && `due ${item.dueDate}`, item.priority]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </p>
                  <Evidence item={item} seek={seek} />
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {(['decision', 'open_question'] as const).map((kind) => {
        const rows = data.decisions.filter((d) => d.kind === kind);
        const title = kind === 'decision' ? 'Decisions' : 'Open questions';
        return (
          rows.length > 0 && (
            <section key={kind} aria-label={title} className="mb-6 space-y-2">
              <h2 className="font-semibold">{title}</h2>
              <ul className="space-y-2 text-sm">
                {rows.map((d) => (
                  <li key={d.id} className="rounded-md border px-3 py-2">
                    <p>
                      <strong>{d.text}</strong>
                      {d.decidedBy && (
                        <span className="ml-2 text-muted-foreground">{d.decidedBy}</span>
                      )}
                    </p>
                    <Evidence item={d} seek={seek} />
                  </li>
                ))}
              </ul>
            </section>
          )
        );
      })}
      {data.speakers.length > 0 && (
        <section aria-label="Speakers" className="mb-6 space-y-2">
          {data.speakers.map((speaker) => (
            <form
              key={speaker.id}
              className="flex items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                const name = String(new FormData(event.currentTarget).get('name'));
                rename.mutate({ speakerId: speaker.id, name });
              }}
            >
              <label htmlFor={speaker.id} className="w-28 text-sm">
                {speaker.label}
              </label>
              <Input
                id={speaker.id}
                name="name"
                maxLength={80}
                placeholder="Name"
                defaultValue={speaker.name ?? ''}
                className="max-w-60"
              />
              <Button type="submit" variant="outline" disabled={rename.isPending}>
                Save
              </Button>
            </form>
          ))}
          {rename.isError && <p role="alert">Could not save that name.</p>}
        </section>
      )}
      {data.segments.length === 0 ? (
        <EmptyState title="No transcript yet">It appears here once it is written.</EmptyState>
      ) : (
        <ol className="space-y-1">
          {data.segments.map((segment) => (
            <li key={segment.id}>
              <button
                type="button"
                aria-current={segment.id === playingId ? 'true' : undefined}
                className={cn(
                  'flex w-full gap-3 rounded-md px-2 py-1 text-left hover:bg-muted',
                  segment.id === playingId && 'bg-accent',
                )}
                onClick={() => seek(segment.startMs)}
              >
                <span className="w-16 shrink-0 text-sm text-muted-foreground">
                  {clock(segment.startMs)}
                </span>
                <span>
                  {segment.speakerId && <strong>{names.get(segment.speakerId)}: </strong>}
                  {segment.text}
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}
