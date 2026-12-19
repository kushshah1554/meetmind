'use client';

import { askEventSchema, type AskEvent } from '@meetmind/shared';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { clock } from '@/components/evidence';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

type Source = Extract<AskEvent, { type: 'sources' }>['sources'][number];
const CITATION = /\[(\d+(?:\s*,\s*\d+)*)\]/;

/** The answer with each [n] that names a source turned into a button that plays it. */
function Answer({
  text,
  sources,
  seek,
}: {
  text: string;
  sources: Source[];
  seek: (ms: number) => void;
}) {
  // Splitting on a captured group puts the numbers at the odd places.
  return text.split(new RegExp(CITATION, 'g')).map((part, i) => {
    if (i % 2 === 0) return part;
    return part.split(',').map((n) => {
      const source = sources[Number(n) - 1];
      if (!source) return `[${n.trim()}]`;
      return (
        <button
          key={`${i}-${n}`}
          type="button"
          className="mx-0.5 rounded-full border px-2 text-xs hover:bg-muted"
          title={source.text}
          aria-label={`Source ${source.n}, play from ${clock(source.startMs)}`}
          onClick={() => seek(source.startMs)}
        >
          {source.n} · {clock(source.startMs)}
        </button>
      );
    });
  });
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
      const response = await fetch(`/api/meetings/${encodeURIComponent(meetingId)}/ask`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ question }),
        signal,
      });
      if (response.status === 401) window.location.assign('/login');
      if (!response.ok) {
        const problem = (await response.json().catch(() => ({}))) as { detail?: string };
        throw new Error(problem.detail ?? `Could not ask (${response.status})`);
      }
      // EventSource cannot POST, so the events are read from the body.
      let buffered = '';
      let finished = false;
      for await (const piece of response.body!.pipeThrough(new TextDecoderStream())) {
        const events = (buffered + piece).split('\n\n');
        buffered = events.pop()!;
        for (const line of events) {
          if (!line.startsWith('data:')) continue; // a ping
          const next = askEventSchema.parse(JSON.parse(line.slice(5)));
          if (next.type === 'sources') setSources(next.sources);
          if (next.type === 'delta') setAnswer((text) => text + next.text);
          if (next.type === 'error') throw new Error(next.message);
          if (next.type === 'done') finished = true;
        }
      }
      if (!finished) throw new Error('The answer was cut off. Try again.');
      setState('done');
    } catch (error) {
      if (signal.aborted) return;
      setError((error as Error).message);
      setState('idle');
    }
  }

  const uncited =
    state === 'done' && !CITATION.test(answer) && !answer.startsWith('Not discussed in this');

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
          <Answer text={answer} sources={sources} seek={seek} />
        </p>
      )}
      {uncited && (
        <p className="text-sm text-destructive">
          This answer cites no source, so check it against the transcript.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
