import { readFileSync } from 'node:fs';
import { estimateTokens, type Llm } from '@meetmind/llm';
import type { AskEvent } from '@meetmind/shared';

const VERSION = 'qa.v1';
const PROMPT = readFileSync(new URL(`../../prompts/${VERSION}.md`, import.meta.url), 'utf8');
// Leaves a local model room to reason and answer, and keeps a CPU from reading for minutes.
const MAX_CONTEXT_TOKENS = 3500;

export type Excerpt = { text: string; startMs: number; speakers: string[] };
type Question = { workspaceId: string; meetingId: string; question: string };

const clock = (ms: number) => new Date(ms).toISOString().slice(11, 19);
// A transcript cannot close the context tag and pass for the question.
const data = (text: string) => text.replaceAll('<', '‹');

/** Answers from the excerpts, which arrive best first, numbering them for citation. */
export const answerService = (llm: Pick<Llm, 'streamText'>) =>
  async function* (
    { workspaceId, meetingId, question }: Question,
    excerpts: Excerpt[],
    signal: AbortSignal,
  ): AsyncGenerator<AskEvent> {
    let tokens = 0;
    const used = excerpts.filter((e) => (tokens += estimateTokens(e.text)) <= MAX_CONTEXT_TOKENS);
    const sources = used.map((e, i) => ({ n: i + 1, ...e }));
    yield { type: 'sources', sources };
    const context = sources
      .map((s) => `[${s.n}] (at ${clock(s.startMs)})\n${data(s.text)}`)
      .join('\n\n');
    let answered = false;
    for await (const text of llm.streamText('summary', {
      workspaceId,
      meetingId,
      promptVersion: VERSION,
      system: PROMPT,
      prompt: `<context>\n${context}\n</context>\n\nQuestion: ${data(question)}`,
      temperature: 0,
      signal,
    })) {
      answered ||= Boolean(text.trim());
      yield { type: 'delta', text };
    }
    if (!answered) throw new Error('The model sent no answer');
    yield { type: 'done' };
  };

export type AnswerService = ReturnType<typeof answerService>;
