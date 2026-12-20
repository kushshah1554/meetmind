'use client';

import { threadListSchema, threadSchema } from '@meetmind/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Answer,
  askEvents,
  askRequest,
  isUncited,
  type Source,
  Uncited,
} from '@/components/ask-meeting';
import { clock } from '@/components/evidence';
import { MomentPlayer } from '@/components/moment-player';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { apiGet } from '@/lib/api';

type Message = { role: 'user' | 'assistant'; content: string; sources: Source[] };

/** One answer with the meetings it came from. */
function Reply({ message, streaming }: { message: Message; streaming: boolean }) {
  const [playing, setPlaying] = useState<{ source: Source; clicks: number }>();
  const play = (source: Source) =>
    setPlaying((last) => ({ source, clicks: (last?.clicks ?? 0) + 1 }));
  const groups = new Map<string, Source[]>();
  for (const source of message.sources) {
    const id = source.meetingId!;
    groups.set(id, [...(groups.get(id) ?? []), source]);
  }

  return (
    <div className="space-y-2">
      <p aria-live="polite" aria-busy={streaming} className="whitespace-pre-line">
        <Answer text={message.content} sources={message.sources} seek={play} />
      </p>
      {!streaming && message.content && isUncited(message.content) && <Uncited />}
      {playing && (
        <MomentPlayer
          key={playing.clicks}
          meetingId={playing.source.meetingId!}
          startMs={playing.source.startMs}
        />
      )}
      {groups.size > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-muted-foreground">
            Sources from {groups.size} {groups.size === 1 ? 'meeting' : 'meetings'}
          </summary>
          {[...groups].map(([meetingId, sources]) => (
            <section key={meetingId} className="mt-2">
              <h3 className="font-semibold">
                <Link href={`/meetings/${meetingId}`} className="hover:underline">
                  {sources[0]!.title}
                </Link>
                <span className="ml-2 font-normal text-muted-foreground">
                  {sources[0]!.meetingDate}
                </span>
              </h3>
              <ul className="space-y-1">
                {sources.map((source) => (
                  <li key={source.n} className="flex gap-2">
                    <Button type="button" variant="outline" size="sm" onClick={() => play(source)}>
                      {source.n} · {clock(source.startMs)}
                    </Button>
                    <span className="line-clamp-3 whitespace-pre-line">{source.text}</span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </details>
      )}
    </div>
  );
}

export default function AskPage() {
  const client = useQueryClient();
  const threads = useQuery({
    queryKey: ['threads'],
    queryFn: () => apiGet('/ask/threads', threadListSchema),
  });
  const [threadId, setThreadId] = useState<string>();
  const [messages, setMessages] = useState<Message[]>([]);
  const [searched, setSearched] = useState<string>();
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController>(null);
  useEffect(() => () => request.current?.abort(), []);

  /** Leaves whatever is being answered and shows another conversation, or an empty one. */
  function show(id?: string) {
    request.current?.abort();
    const { signal } = (request.current = new AbortController());
    setThreadId(id);
    setMessages([]);
    setSearched(undefined);
    setAsking(false);
    setError('');
    if (!id) return;
    apiGet(`/ask/threads/${id}`, threadSchema).then(
      (thread) => !signal.aborted && setMessages(thread.messages),
      () => !signal.aborted && setError('Could not load that conversation.'),
    );
  }

  async function ask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const question = String(new FormData(form).get('question')).trim();
    if (!question) return;
    request.current?.abort();
    const { signal } = (request.current = new AbortController());
    const before = messages;
    const reply: Message = { role: 'assistant', content: '', sources: [] };
    const update = () =>
      setMessages([...before, { role: 'user', content: question, sources: [] }, { ...reply }]);
    update();
    setSearched(undefined);
    setError('');
    setAsking(true);
    try {
      const response = await askRequest('/ask', { question, threadId }, signal);
      let saved: string | undefined;
      for await (const next of askEvents(response)) {
        if (next.type === 'error') throw new Error(next.message);
        if (next.type === 'sources') {
          reply.sources = next.sources;
          setSearched(next.searched);
        }
        if (next.type === 'delta') reply.content += next.text;
        if (next.type === 'done') saved = next.threadId;
        update();
      }
      if (!saved) throw new Error('The answer was cut off. Try again.');
      setThreadId(saved);
      form.reset();
      void client.invalidateQueries({ queryKey: ['threads'] });
    } catch (error) {
      if (signal.aborted) return;
      // Nothing of a failed exchange was saved, so none of it stays on screen.
      setMessages(before);
      setError((error as Error).message);
    }
    setAsking(false);
  }

  return (
    <>
      <div className="mb-4 flex items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold">Ask</h1>
        <Button type="button" variant="outline" onClick={() => show()}>
          New conversation
        </Button>
      </div>
      <p className="mb-4 text-xs text-muted-foreground">
        AI-generated, may contain errors. Click a source to hear it.
      </p>
      {!!threads.data?.items.length && (
        <label className="mb-4 flex items-center gap-2 text-sm">
          Earlier
          <select
            value={threadId ?? ''}
            onChange={(event) => show(event.target.value || undefined)}
            className="h-8 min-w-0 flex-1 rounded-lg border border-input bg-background px-2"
          >
            <option value="">—</option>
            {threads.data.items.map((thread) => (
              <option key={thread.id} value={thread.id}>
                {thread.title}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="mb-4 space-y-4">
        {messages.map((message, i) =>
          message.role === 'user' ? (
            <p key={i} className="rounded-md bg-muted px-3 py-2 font-medium">
              {message.content}
            </p>
          ) : (
            <Reply key={i} message={message} streaming={asking && i === messages.length - 1} />
          ),
        )}
      </div>
      {searched && <p className="mb-2 text-xs text-muted-foreground">Searched: {searched}</p>}
      {asking && !messages.at(-1)?.content && <p role="status">Thinking… this can take a while.</p>}
      {error && <p role="alert">{error}</p>}
      <form className="flex gap-2" onSubmit={ask}>
        <Input
          name="question"
          required
          maxLength={500}
          aria-label="Question about your meetings"
          placeholder="What did Ramesh commit to this month?"
        />
        <Button type="submit" disabled={asking}>
          Ask
        </Button>
      </form>
    </>
  );
}
