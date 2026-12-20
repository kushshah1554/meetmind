'use client';

import {
  EMAIL_TONES,
  emailDraftsSchema,
  emailEventSchema,
  type EmailDraft,
} from '@meetmind/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { askRequest, serverEvents } from '@/components/ask-meeting';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useToast } from '@/components/providers';
import { apiGet } from '@/lib/api';

type Text = { subject: string; body: string };

/** Write a follow-up email, correct it, and take it wherever it is sent from. */
export function FollowUpEmail({ meetingId }: { meetingId: string }) {
  const path = `/meetings/${encodeURIComponent(meetingId)}/emails`;
  const client = useQueryClient();
  const queryKey = ['emails', meetingId];
  const drafts = useQuery({ queryKey, queryFn: () => apiGet(path, emailDraftsSchema) });
  const [tone, setTone] = useState<EmailDraft['tone']>('friendly');
  const [chosen, setChosen] = useState<string>();
  // What the person has typed, until it is saved or discarded.
  const [edited, setEdited] = useState<Text>();
  const toast = useToast();
  const request = useRef<AbortController>(null);
  useEffect(() => () => request.current?.abort(), []);
  const shown = drafts.data?.items.find((d) => d.id === chosen) ?? drafts.data?.items[0];
  const text = edited ?? shown;

  const show = async (id: string) => {
    await client.invalidateQueries({ queryKey });
    setChosen(id);
    setEdited(undefined);
  };
  const generate = useMutation({
    mutationFn: async () => {
      const { signal } = (request.current = new AbortController());
      const response = await askRequest(`${path}/generate`, { tone }, signal);
      for await (const event of serverEvents(response, emailEventSchema)) {
        if (event.type === 'error') throw new Error(event.message);
        return event.draft.id;
      }
      throw new Error('The draft was cut off. Try again.');
    },
    onSuccess: show,
  });
  const save = useMutation({
    mutationFn: async (body: Text & { tone: EmailDraft['tone'] }) => {
      const response = await askRequest(path, body, new AbortController().signal);
      return ((await response.json()) as EmailDraft).id;
    },
    onSuccess: (id) => {
      toast('Saved as a new version.');
      return show(id);
    },
  });
  const other = useMutation({
    mutationFn: async (action: 'copy' | 'send') => {
      const { subject, body } = text!;
      if (action === 'copy') {
        await navigator.clipboard.writeText(`Subject: ${subject}\n\n${body}`);
        return 'Copied.';
      }
      await askRequest(`${path}/send-test`, { subject, body }, new AbortController().signal);
      return 'Sent to your own address.';
    },
    onSuccess: toast,
  });
  const change = (part: Partial<Text>) => {
    setEdited({ subject: text!.subject, body: text!.body, ...part });
  };
  const failed = generate.error ?? save.error ?? other.error;

  return (
    <section aria-label="Follow-up email" className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <label htmlFor="tone">Tone</label>
        <select
          id="tone"
          className="rounded-md border bg-background px-2 py-1 capitalize"
          value={tone}
          onChange={(e) => setTone(e.target.value as EmailDraft['tone'])}
        >
          {EMAIL_TONES.map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
        {/* Waits for unsaved changes, which the new draft would replace on screen. */}
        <Button
          type="button"
          disabled={generate.isPending || !!edited}
          onClick={() => generate.mutate()}
        >
          {shown ? 'Write again' : 'Write email'}
        </Button>
        {shown && drafts.data!.items.length > 1 && (
          <select
            aria-label="Version"
            className="rounded-md border bg-background px-2 py-1"
            value={shown.id}
            disabled={!!edited}
            onChange={(e) => setChosen(e.target.value)}
          >
            {drafts.data!.items.map((d) => (
              <option key={d.id} value={d.id}>
                {new Date(d.createdAt).toLocaleString()} · {d.tone}
              </option>
            ))}
          </select>
        )}
      </div>
      {generate.isPending && <p role="status">Writing… this can take a few minutes.</p>}
      {drafts.isError && <p role="alert">Could not load the drafts.</p>}
      {shown && text && (
        <>
          <Input
            aria-label="Subject"
            maxLength={200}
            value={text.subject}
            onChange={(e) => change({ subject: e.target.value })}
          />
          <textarea
            aria-label="Email text"
            className="w-full rounded-md border bg-background p-3 text-sm"
            rows={18}
            maxLength={20000}
            value={text.body}
            onChange={(e) => change({ body: e.target.value })}
          />
          <p className="text-xs text-muted-foreground">
            AI-generated: read it before you send it. Name the speakers on the Transcript tab, then
            write again, to have real names in it.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {edited && (
              <>
                <Button
                  type="button"
                  disabled={save.isPending || !text.subject.trim() || !text.body.trim()}
                  onClick={() => save.mutate({ ...edited, tone: shown.tone })}
                >
                  Save
                </Button>
                <Button type="button" variant="outline" onClick={() => setEdited(undefined)}>
                  Discard changes
                </Button>
              </>
            )}
            <Button type="button" variant="outline" onClick={() => other.mutate('copy')}>
              Copy
            </Button>
            <a
              className={buttonVariants({ variant: 'outline' })}
              href={`mailto:?subject=${encodeURIComponent(text.subject)}&body=${encodeURIComponent(text.body.replaceAll('\n', '\r\n'))}`}
            >
              Open in mail app
            </a>
            <Button
              type="button"
              variant="outline"
              disabled={other.isPending}
              onClick={() => other.mutate('send')}
            >
              Send test to me
            </Button>
          </div>
        </>
      )}
      {failed && <p role="alert">{failed.message}</p>}
    </section>
  );
}
