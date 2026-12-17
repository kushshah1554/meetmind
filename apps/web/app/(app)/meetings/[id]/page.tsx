'use client';

import { transcriptViewSchema } from '@meetmind/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'next/navigation';
import { EmptyState } from '@/components/empty-state';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { apiGet } from '@/lib/api';

// 3723000 -> "1:02:03"
const clock = (ms: number) =>
  new Date(ms)
    .toISOString()
    .slice(11, 19)
    .replace(/^00:0?|^0/, '');

export default function MeetingPage() {
  const { id } = useParams<{ id: string }>();
  const client = useQueryClient();
  const queryKey = ['transcript', id];
  const { data, isPending, isError } = useQuery({
    queryKey,
    queryFn: () => apiGet(`/meetings/${encodeURIComponent(id)}/transcript`, transcriptViewSchema),
  });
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

  if (isPending) return <p role="status">Loading transcript…</p>;
  if (isError) return <p role="alert">Could not load this meeting.</p>;
  const names = new Map(data.speakers.map((s) => [s.id, s.name ?? s.label]));

  return (
    <>
      <h1 className="mb-4 text-2xl font-semibold">{data.title}</h1>
      {data.speakersFailed && (
        <p className="mb-4 text-sm text-muted-foreground">
          Speakers could not be identified, so the transcript has no names.
        </p>
      )}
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
        <EmptyState title="No transcript yet">Reload once the meeting is ready.</EmptyState>
      ) : (
        <ol className="space-y-3">
          {data.segments.map((segment) => (
            <li key={segment.id} className="flex gap-3">
              <span className="w-16 shrink-0 text-sm text-muted-foreground">
                {clock(segment.startMs)}
              </span>
              <p>
                {segment.speakerId && <strong>{names.get(segment.speakerId)}: </strong>}
                {segment.text}
              </p>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}
