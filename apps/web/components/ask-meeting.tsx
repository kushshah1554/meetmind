'use client';

import { askEventSchema, type AskEvent } from '@meetmind/shared';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { z } from 'zod';
import { clock } from '@/components/evidence';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export type Source = Extract<AskEvent, { type: 'sources' }>['sources'][number];
// [2] is source 2, and [2.5] is its fifth line.
const CITATION = /\[(\d+(?:\.\d+)?(?:\s*,\s*\d+(?:\.\d+)?)*)\]/;

/**
 * The answer with each citation of a source turned into a button that plays the cited line, or
 * the source from its start if there is no such line.
 */
export function Answer({
  text,
  sources,
  seek,
}: {
  text: string;
  sources: Source[];
  seek: (source: Source) => void;
}) {
  // Splitting on a captured group puts the numbers at the odd places.
  return text.split(new RegExp(CITATION, 'g')).map((part, i) => {
    if (i % 2 === 0) return part;
    return part.split(',').map((n) => {
      const [number, line] = n.split('.').map(Number);
      const found = sources[number! - 1];
      if (!found) return `[${n.trim()}]`;
      const source = { ...found, startMs: found.lines?.[line! - 1] ?? found.startMs };
      return (
        <button
          key={`${i}-${n}`}
          type="button"
          className="mx-0.5 rounded-full border px-2 text-xs hover:bg-muted"
          title={source.text}
          aria-label={`Source ${source.n}, play from ${clock(source.startMs)}`}
          onClick={() => seek(source)}
        >
          {source.n} · {clock(source.startMs)}
        </button>
      );
    });
  });
}

export const isUncited = (answer: string) =>
  !CITATION.test(answer) && !answer.startsWith('Not discussed in');

export const Uncited = () => (
  <p className="text-sm text-destructive">
    This answer cites no source, so check it against the transcript.
  </p>
);

export async function askRequest(path: string, body: object, signal: AbortSignal) {
  const response = await fetch(`/api${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  if (response.status === 401) window.location.assign('/login');
  if (!response.ok) {
    const problem = (await response.json().catch(() => ({}))) as { detail?: string };
    throw new Error(problem.detail ?? `The request failed (${response.status})`);
  }
  return response;
}

/** The events of an answer. EventSource cannot POST, so they are read from the body. */
export const askEvents = (response: Response) => serverEvents(response, askEventSchema);

export async function* serverEvents<T extends z.ZodType>(
  response: Response,
  schema: T,
): AsyncGenerator<z.infer<T>> {
  let buffered = '';
  for await (const piece of response.body!.pipeThrough(new TextDecoderStream())) {
    const events = (buffered + piece).split('\n\n');
    buffered = events.pop()!;
    for (const line of events) {
      if (!line.startsWith('data:')) continue; // a ping
      yield schema.parse(JSON.parse(line.slice(5)));
    }
  }
}

export function AskMeeting({ meetingId, seek }: { meetingId: string; seek: (ms: number) => void }) {
  const [sources, setSources] = useState<Source[]>([]);
  const [answer, setAnswer] = useState('');
  const [state, setState] = useState<'idle' | 'asking' | 'done'>('idle');
  const [error, setError] = useState('');
  const request = useRef<AbortController>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function ask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const question = String(new FormData(event.currentTarget).get('question')).trim();
    if (!question) return;
    request.current?.abort();
    const { signal } = (request.current = new AbortController());
    setSources([]);
    setAnswer('');
    setError('');
    setState('asking');
    try {
      const path = `/meetings/${encodeURIComponent(meetingId)}/ask`;
      const response = await askRequest(path, { question }, signal);
      let finished = false;
      for await (const next of askEvents(response)) {
        if (next.type === 'sources') setSources(next.sources);
        if (next.type === 'delta') setAnswer((text) => text + next.text);
        if (next.type === 'error') throw new Error(next.message);
        if (next.type === 'done') finished = true;
      }
      if (!finished) throw new Error('The answer was cut off. Try again.');
      setState('done');
    } catch (error) {
      if (signal.aborted) return;
      setError((error as Error).message);
      setState('idle');
    }
  }

  const uncited = state === 'done' && isUncited(answer);

  return (
    <section aria-label="Ask" className="space-y-3">
      <form className="flex gap-2" onSubmit={ask}>
        <Input
          name="question"
          required
          maxLength={500}
          aria-label="Question about this meeting"
          placeholder="What did we decide about the budget?"
        />
        <Button type="submit" disabled={state === 'asking'}>
          Ask
        </Button>
      </form>
      {state === 'asking' && !answer && <p role="status">Thinking… this can take a while.</p>}
      {answer && (
        <p aria-live="polite" aria-busy={state === 'asking'} className="whitespace-pre-line">
          <Answer text={answer} sources={sources} seek={(s) => seek(s.startMs)} />
        </p>
      )}
      {uncited && <Uncited />}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
