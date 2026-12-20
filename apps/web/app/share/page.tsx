'use client';

import { sharedMeetingSchema } from '@meetmind/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { AudioPlayer } from '@/components/audio-player';
import { clock, Evidence } from '@/components/evidence';
import { SkeletonList } from '@/components/ui/skeleton';
import { apiSend } from '@/lib/api';

export default function SharePage() {
  // After the #, so the browser never sends it to a server or into a log.
  const [token, setToken] = useState('');
  useEffect(() => {
    const read = () => setToken(window.location.hash.slice(1));
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);
  const { data, error } = useQuery({
    queryKey: ['share', token],
    queryFn: async () =>
      sharedMeetingSchema.parse(await (await apiSend('POST', '/share', { token })).json()),
    enabled: !!token,
    retry: false,
    staleTime: Infinity, // a new audio link would restart the player
  });
  const player = useRef<HTMLAudioElement>(null);

  if (error)
    return (
      <p className="p-6" role="alert">
        {error.message}
      </p>
    );
  if (!data) {
    return (
      <main className="mx-auto max-w-3xl p-6">
        <SkeletonList rows={5} />
      </main>
    );
  }
  const names = new Map(data.speakers.map((s) => [s.id, s.name ?? s.label]));
  const seek = data.audio
    ? (ms: number) => {
        if (!player.current) return;
        player.current.currentTime = ms / 1000;
        void player.current.play();
      }
    : undefined;

  return (
    <main className="mx-auto max-w-3xl space-y-6 p-6">
      <header>
        <h1 className="text-2xl font-semibold">{data.title}</h1>
        <p className="text-xs text-muted-foreground">
          Shared read only until {new Date(data.expiresAt).toLocaleString()}. AI-generated, may
          contain errors.
        </p>
      </header>
      {data.audio && <AudioPlayer {...data.audio} audioRef={player} onTime={() => {}} />}
      {data.summary && (
        <section aria-label="Summary" className="space-y-2">
          <h2 className="font-semibold">Summary</h2>
          <p>{data.summary.tldr}</p>
          <p className="whitespace-pre-line text-sm text-muted-foreground">
            {data.summary.overview}
          </p>
        </section>
      )}
      {data.actionItems.length > 0 && (
        <section aria-label="Action items" className="space-y-2 text-sm">
          <h2 className="text-base font-semibold">Action items</h2>
          {data.actionItems.map((i) => {
            const owner = i.ownerSpeakerId ? names.get(i.ownerSpeakerId) : i.ownerName;
            return (
              <div key={i.id}>
                <p>
                  <strong>{i.task}</strong>
                  <span className="ml-2 text-muted-foreground">
                    {[owner ?? 'No owner', i.dueDate && `due ${i.dueDate}`, i.status]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </p>
                <Evidence item={i} seek={seek} />
              </div>
            );
          })}
        </section>
      )}
      {data.decisions.length > 0 && (
        <section aria-label="Decisions and open questions" className="space-y-2 text-sm">
          <h2 className="text-base font-semibold">Decisions and open questions</h2>
          {data.decisions.map((d) => (
            <div key={d.id}>
              <p>
                <strong>{d.text}</strong>
                <span className="ml-2 text-muted-foreground">
                  {d.kind === 'open_question' ? 'open question' : d.decidedBy}
                </span>
              </p>
              <Evidence item={d} seek={seek} />
            </div>
          ))}
        </section>
      )}
      <section aria-label="Transcript" className="space-y-1">
        <h2 className="font-semibold">Transcript</h2>
        {data.segments.map((s) => (
          <p key={s.id} className="flex gap-3">
            {seek ? (
              <button
                type="button"
                className="w-16 shrink-0 text-left text-sm text-muted-foreground hover:underline"
                onClick={() => seek(s.startMs)}
              >
                {clock(s.startMs)}
              </button>
            ) : (
              <span className="w-16 shrink-0 text-sm text-muted-foreground">
                {clock(s.startMs)}
              </span>
            )}
            <span>
              {s.speakerId && <strong>{names.get(s.speakerId)}: </strong>}
              {s.text}
            </span>
          </p>
        ))}
      </section>
    </main>
  );
}
