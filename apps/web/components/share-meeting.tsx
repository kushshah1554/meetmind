'use client';

import { createdShareSchema, shareListSchema } from '@meetmind/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { apiGet, apiSend } from '@/lib/api';

/** Read-only links to one meeting. */
export function ShareMeeting({ meetingId }: { meetingId: string }) {
  const path = `/meetings/${encodeURIComponent(meetingId)}/shares`;
  const client = useQueryClient();
  const queryKey = ['shares', meetingId];
  const links = useQuery({ queryKey, queryFn: () => apiGet(path, shareListSchema) });
  const refresh = () => client.invalidateQueries({ queryKey });
  const create = useMutation({
    mutationFn: async (body: { days: number; hideAudio: boolean }) => {
      const response = await apiSend('POST', path, body);
      const { token } = createdShareSchema.parse(await response.json());
      return `${window.location.origin}/share#${token}`;
    },
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: (id: string) => apiSend('DELETE', `${path}/${id}`),
    onSuccess: () => {
      create.reset();
      return refresh();
    },
  });
  const failed = links.error ?? create.error ?? remove.error;

  return (
    <section aria-label="Share" className="max-w-2xl space-y-3 text-sm">
      <p className="text-muted-foreground">
        Anyone with a link can read the summary, items and transcript, without an account.
      </p>
      <form
        className="flex flex-wrap items-center gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          create.mutate({ days: Number(form.get('days')), hideAudio: form.has('hideAudio') });
        }}
      >
        <label>
          Expires in{' '}
          <select
            name="days"
            defaultValue="7"
            className="rounded-md border bg-background px-2 py-1"
          >
            <option value="1">1 day</option>
            <option value="7">7 days</option>
            <option value="30">30 days</option>
          </select>
        </label>
        <label className="flex items-center gap-1">
          <input type="checkbox" name="hideAudio" /> Hide the audio
        </label>
        <Button type="submit" disabled={create.isPending}>
          Make link
        </Button>
      </form>
      {create.data && (
        <>
          <Input
            readOnly
            aria-label="Share link"
            value={create.data}
            onFocus={(e) => e.target.select()}
          />
          <p className="text-xs text-muted-foreground">Copy it now: it is not shown again.</p>
        </>
      )}
      <ul className="space-y-2">
        {links.data?.items.map((link) => (
          <li key={link.id} className="flex items-center gap-3">
            <span className="flex-1">
              Until {new Date(link.expiresAt).toLocaleString()}
              {link.hideAudio ? ', without audio' : ', with audio'}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={remove.isPending}
              onClick={() => remove.mutate(link.id)}
            >
              Stop sharing
            </Button>
          </li>
        ))}
      </ul>
      {failed && <p role="alert">{failed.message}</p>}
    </section>
  );
}
