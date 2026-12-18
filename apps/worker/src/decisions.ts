import { z } from 'zod';
import type { Spoken } from './chunking.js';
import { dedupe, locate, squash } from './grounding.js';
import { parseClock, timeIn } from './times.js';

export const DECISIONS = 'decisions.v1';

const SLACK_MS = 60_000;

export const decisionsSchema = (from: number, to: number) => {
  const time = timeIn(from - SLACK_MS, to + SLACK_MS);
  return z.object({
    decisions: z.array(
      z.object({ text: z.string(), decidedBy: z.array(z.string()), time, quote: z.string() }),
    ),
    questions: z.array(z.object({ text: z.string(), time, quote: z.string() })),
  });
};
type Extracted = z.infer<ReturnType<typeof decisionsSchema>>;

export type Found = {
  kind: 'decision' | 'open_question';
  text: string;
  decidedBy: string | null;
  timeMs: number;
  quote: string;
  verified: boolean;
};

/** Same check as for action items: the quote must be in the transcript, or it is unverified. */
export function groundDecisions(out: Extracted, lines: Spoken[], speakerNames: string[]) {
  const said = ` ${squash(lines.map((l) => l.text).join(' '))} `;
  const known = new Set(speakerNames.map(squash));
  const check = (item: { time: string; quote: string }) => {
    const claimed = parseClock(item.time)!;
    const found = locate(item.quote, lines, claimed);
    return { timeMs: found ?? claimed, verified: found !== null, quote: item.quote };
  };
  return [
    ...out.decisions.map(({ text, decidedBy, ...item }): Found => {
      // Only people who are speakers here or were named in this part.
      const who = decidedBy.filter((n) => known.has(squash(n)) || said.includes(` ${squash(n)} `));
      return { kind: 'decision', text, decidedBy: who.join(', ') || null, ...check(item) };
    }),
    ...out.questions.map(({ text, ...item }): Found => ({
      kind: 'open_question',
      text,
      decidedBy: null,
      ...check(item),
    })),
  ];
}

/** The same decision or question found in overlapping chunks is one item. */
export const mergeFound = (items: Found[], embed?: (texts: string[]) => Promise<number[][]>) =>
  dedupe(
    items,
    {
      text: (i) => i.text,
      compatible: (a, b) => a.kind === b.kind,
      fill: (kept, other) => {
        kept.decidedBy ??= other.decidedBy;
      },
    },
    embed,
  );
