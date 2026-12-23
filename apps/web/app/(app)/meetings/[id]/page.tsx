'use client';

import {
  meetingAudioSchema,
  meetingProgressSchema,
  transcriptViewSchema,
  type MeetingProgress,
} from '@meetmind/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { ActionList } from '@/components/action-list';
import { AskMeeting } from '@/components/ask-meeting';
import { AudioPlayer } from '@/components/audio-player';
import { useConfirm } from '@/components/confirm';
import { EmptyState } from '@/components/empty-state';
import { clock, Evidence } from '@/components/evidence';
import { FollowUpEmail } from '@/components/follow-up-email';
import { ShareMeeting } from '@/components/share-meeting';
import { StageStepper } from '@/components/stage-stepper';
import { Button, buttonVariants } from '@/components/ui/button';
import { Skeleton, SkeletonList } from '@/components/ui/skeleton';
import { Input } from '@/components/ui/input';
import { apiGet, apiSend, useMe } from '@/lib/api';
import { cn } from '@/lib/utils';

const PART_TITLES = {
  summary: 'Summary',
  actions: 'Action items',
  decisions: 'Decisions',
};

const TABS = [
  ['summary', 'Summary'],
  ['actions', 'Action items'],
  ['decisions', 'Decisions'],
  ['transcript', 'Transcript'],
  ['ask', 'Ask'],
  ['email', 'Email'],
  ['share', 'Share'],
] as const;
type Tab = (typeof TABS)[number][0];

export default function MeetingPage() {
  const { id } = useParams<{ id: string }>();
  const [tab, setTab] = useState<Tab>('summary');
  const client = useQueryClient();
  const viewer = useMe().data?.workspace.role === 'viewer';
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
  // Raised by a retry: the stream was closed when the meeting failed, and is opened again.
  const [attempt, setAttempt] = useState(0);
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
  }, [id, client, attempt]);

  const audio = useQuery({
    queryKey: ['audio', id],
    queryFn: () => apiGet(`/meetings/${encodeURIComponent(id)}/audio`, meetingAudioSchema),
    enabled:
      progress?.status === 'ready' ||
      progress?.stages.some((s) => s.stage === 'media' && s.status === 'completed') === true,
    staleTime: Infinity, // a new link would restart the player
    retry: false, // a meeting without audio, such as the sample, says so once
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

  const retry = useMutation({
    mutationFn: async () => {
      const response = await fetch(`/api/meetings/${encodeURIComponent(id)}/retry`, {
        method: 'POST',
      });
      if (!response.ok) throw new Error(`Could not start it again (${response.status})`);
    },
    onSuccess: () => setAttempt((n) => n + 1),
  });

  const router = useRouter();
  const [confirm, confirmation] = useConfirm();
  const remove = useMutation({
    mutationFn: () => apiSend('DELETE', `/meetings/${encodeURIComponent(id)}`),
    onSuccess: () => {
      client.removeQueries({ queryKey });
      void client.invalidateQueries({ queryKey: ['meetings'] });
      router.push('/meetings');
    },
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

  if (isPending) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-1/2" />
        <SkeletonList rows={5} />
      </div>
    );
  }
  if (isError) return <p role="alert">Could not load this meeting.</p>;
  const names = new Map(data.speakers.map((s) => [s.id, s.name ?? s.label]));

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold">{data.title}</h1>
        <a
          href={`/api/meetings/${encodeURIComponent(id)}/export`}
          download
          className={buttonVariants({ variant: 'outline' })}
        >
          Export Markdown
        </a>
        {!viewer && (
          <Button
            variant="outline"
            disabled={remove.isPending}
            onClick={() =>
              confirm({
                title: 'Delete this meeting?',
                description:
                  'Its recording and everything built from it are deleted too. This cannot be undone.',
                action: 'Delete',
                onConfirm: () => remove.mutate(),
              })
            }
          >
            Delete meeting
          </Button>
        )}
      </div>
      {confirmation}
      {remove.isError && <p role="alert">{remove.error.message}</p>}
      {progress && (
        <StageStepper
          {...progress}
          onRetry={viewer ? undefined : () => retry.mutate()}
          retrying={retry.isPending}
          retryError={retry.isError ? retry.error.message : undefined}
        />
      )}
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
                    onClick={() => {
                      if (status === 'failed') return regenerate.mutate(part);
                      confirm({
                        title: `Regenerate the ${PART_TITLES[part].toLowerCase()}?`,
                        description:
                          part === 'actions'
                            ? 'The AI writes a new list in place of this one. Your edits, deletions and ticked-off items are lost. This cannot be undone.'
                            : 'The AI writes a new version in place of this one. You cannot go back to the current one.',
                        action: 'Regenerate',
                        onConfirm: () => regenerate.mutate(part),
                      });
                    }}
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
      <div role="tablist" aria-label="Meeting" className="mb-4 flex gap-1 overflow-x-auto border-b">
        {TABS.filter(([key]) => key !== 'share' || !viewer).map(([key, label]) => {
          const count =
            key === 'actions'
              ? data.actionItems.length
              : key === 'decisions'
                ? data.decisions.length
                : 0;
          return (
            <button
              key={key}
              type="button"
              role="tab"
              id={`tab-${key}`}
              aria-selected={tab === key}
              aria-controls="tab-panel"
              className={cn(
                '-mb-px shrink-0 border-b-2 px-3 py-2 text-sm',
                tab === key
                  ? 'border-primary font-semibold'
                  : 'border-transparent text-muted-foreground',
              )}
              onClick={() => setTab(key)}
            >
              {label}
              {count > 0 && ` (${count})`}
            </button>
          );
        })}
      </div>
      <div role="tabpanel" id="tab-panel" aria-labelledby={`tab-${tab}`}>
        {(tab === 'summary' || tab === 'actions' || tab === 'decisions') && (
          <p className="mb-4 text-xs text-muted-foreground">
            AI-generated, may contain errors. Click a time to hear it.
          </p>
        )}
        {/* Kept mounted, so that looking at another tab does not throw the answer away. */}
        <div hidden={tab !== 'ask'}>
          <p className="mb-4 text-xs text-muted-foreground">
            AI-generated, may contain errors. Click a source to hear it.
          </p>
          <AskMeeting key={id} meetingId={id} seek={seek} />
        </div>
        {/* Kept mounted too: writing takes a while, and edits may be unsaved. */}
        <div hidden={tab !== 'email'}>
          <FollowUpEmail key={id} meetingId={id} />
        </div>
        {tab === 'share' && <ShareMeeting meetingId={id} />}
        {tab === 'summary' &&
          !data.summary &&
          (data.parts.some((p) => p.part === 'summary' && p.status === 'failed') ? (
            <EmptyState title="The summary could not be written">
              The model did not give a usable answer. Use Retry above to try again.
            </EmptyState>
          ) : data.status === 'failed' ? (
            <EmptyState title="Nothing to show">
              Processing failed before the analysis. Use Retry above to try again.
            </EmptyState>
          ) : (
            <EmptyState title="No summary yet">
              It appears here once the analysis is done.
            </EmptyState>
          ))}
        {tab === 'summary' && data.summary && (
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
        {tab === 'actions' &&
          (data.actionItems.length === 0 ? (
            <EmptyState title="No action items">Nobody committed to anything clear.</EmptyState>
          ) : (
            <ActionList meetingId={id} items={data.actionItems} names={names} seek={seek} />
          ))}
        {tab === 'decisions' && data.decisions.length === 0 && (
          <EmptyState title="No decisions or open questions">Nothing clear was settled.</EmptyState>
        )}
        {tab === 'decisions' &&
          (['decision', 'open_question'] as const).map((kind) => {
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
        {tab === 'transcript' && data.speakers.length > 0 && (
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
        {tab === 'transcript' &&
          (data.segments.length === 0 ? (
            <EmptyState title={data.status === 'ready' ? 'No speech found' : 'No transcript yet'}>
              {data.status === 'ready'
                ? 'The recording has no speech that could be transcribed.'
                : 'It appears here once it is written.'}
            </EmptyState>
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
          ))}
      </div>
    </>
  );
}
