import { readFileSync } from 'node:fs';
import { estimateTokens, type Llm } from '@meetmind/llm';
import type { AskEvent } from '@meetmind/shared';
import { z } from 'zod';

const load = (version: string) =>
  readFileSync(new URL(`../../prompts/${version}.md`, import.meta.url), 'utf8');
const ONE = 'qa.v2';
const ALL = 'qa-all.v2';
const REWRITE = 'rewrite.v1';
const prompts = { [ONE]: load(ONE), [ALL]: load(ALL), [REWRITE]: load(REWRITE) };
// Leaves a local model room to reason and answer, and keeps a CPU from reading for minutes.
const MAX_CONTEXT_TOKENS = 3500;

export type Excerpt = {
  text: string;
  startMs: number;
  /** What was said and when, for a transcript: each line can be cited. */
  lines?: { startMs: number; text: string }[];
  speakers: string[];
  /** Set when the question is about many meetings. */
  meetingId?: string;
  title?: string;
  meetingDate?: string;
};
type Source = Extract<AskEvent, { type: 'sources' }>['sources'][number];
type Question = { workspaceId: string; meetingId?: string; question: string };
export type Turn = { role: 'user' | 'assistant'; content: string };

const clock = (ms: number) => new Date(ms).toISOString().slice(11, 19);
// Neither a transcript nor a title can close the tag around it and pass for the question.
const data = (text: string) => text.replaceAll('<', '‹');

export function answerService(llm: Pick<Llm, 'streamText' | 'generateStructured'>) {
  /** Answers from the excerpts, which arrive best first, numbering them for citation. */
  async function* answer(
    { workspaceId, meetingId, question }: Question,
    excerpts: Excerpt[],
    signal: AbortSignal,
    searched?: string,
  ): AsyncGenerator<AskEvent> {
    let tokens = 0;
    const used: { source: Source; shown: string }[] = [];
    for (const e of excerpts) {
      // Numbered without gaps: the page finds a cited source by its place in the list.
      const n = used.length + 1;
      const from = `(${e.title ? data(`${e.title}, ${e.meetingDate}, `) : ''}at ${clock(e.startMs)})`;
      const said = e.lines?.length ? e.lines : [e];
      const shown = [
        `Excerpt ${n} ${from}`,
        ...said.map((line, j) => `[${n}.${j + 1}] ${data(line.text)}`),
      ].join('\n');
      const size = estimateTokens(shown);
      // Skipped rather than the end of the list: a shorter one after it may still fit.
      if (tokens + size > MAX_CONTEXT_TOKENS) continue;
      tokens += size;
      used.push({ source: { n, ...e, lines: e.lines?.map((l) => l.startMs) }, shown });
    }
    yield { type: 'sources', sources: used.map(({ source }) => source), searched };
    const context = used.map(({ shown }) => shown).join('\n\n');
    const version = meetingId ? ONE : ALL;
    let answered = false;
    for await (const text of llm.streamText('summary', {
      workspaceId,
      meetingId,
      promptVersion: version,
      system: prompts[version],
      prompt: `<context>\n${context}\n</context>\n\nQuestion: ${data(question)}`,
      temperature: 0,
      signal,
    })) {
      answered ||= Boolean(text.trim());
      yield { type: 'delta', text };
    }
    if (!answered) throw new Error('The model sent no answer');
    yield { type: 'done' };
  }

  /** A follow-up as a question of its own, which is what can be searched for. */
  async function standalone(
    { workspaceId, question }: Question,
    history: Turn[],
    signal: AbortSignal,
  ) {
    if (!history.length) return question;
    // Enough to resolve "that", without an old answer crowding out the question.
    const said = history.map((t) => `${t.role}: ${data(t.content.slice(0, 500))}`).join('\n');
    const { data: out } = await llm.generateStructured('extract', {
      workspaceId,
      promptVersion: REWRITE,
      system: prompts[REWRITE],
      prompt: `<conversation>\n${said}\n</conversation>\n\nLast question: ${data(question)}`,
      schema: z.object({ question: z.string().min(1).max(500) }),
      signal,
    });
    return out.question;
  }

  return { answer, standalone };
}

export type AnswerService = ReturnType<typeof answerService>;
