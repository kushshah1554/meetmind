'use client';

import { meetingAudioSchema } from '@meetmind/shared';
import { useQuery } from '@tanstack/react-query';
import { apiGet } from '@/lib/api';

/** Plays a meeting's recording from one moment, on a page that is not the meeting's. */
export function MomentPlayer({ meetingId, startMs }: { meetingId: string; startMs: number }) {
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
