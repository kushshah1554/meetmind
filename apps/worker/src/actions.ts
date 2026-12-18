import { z } from 'zod';
import type { Spoken } from './chunking.js';
import { parseClock, timeIn } from './times.js';

export const ACTIONS = 'action-items.v1';

const SLACK_MS = 60_000;
const day = (text: string) => /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(text));

/** `meetingDate` is YYYY-MM-DD: a deadline before it, or years after it, is a misreading. */
export const actionsSchema = (from: number, to: number, meetingDate: string) => {
  const latest = new Date(Date.parse(meetingDate) + 2 * 365 * 86_400_000).toISOString();
  return z.object({
    items: z.array(
      z.object({
        task: z.string(),
        owner: z.string().nullable(),
        dueDate: z
          .string()
          .refine(
            (text) => day(text) && text >= meetingDate && text <= latest.slice(0, 10),
            `must be YYYY-MM-DD, from ${meetingDate} to two years later`,
          )
          .nullable(),
        priority: z.enum(['low', 'medium', 'high']).nullable(),
        time: timeIn(from - SLACK_MS, to + SLACK_MS),
        quote: z.string(),
      }),
    ),
  });
};
type Extracted = z.infer<ReturnType<typeof actionsSchema>>['items'][number];

export type Item = Omit<Extracted, 'time'> & { timeMs: number };

/** Lower case, letters and digits only: "Send the report!" and "send the  report" match. */
const squash = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/**
 * Keeps what the transcript backs up. An item whose quote is not in this part is dropped
 * (the model made it up); an owner nobody in this part is called is cleared.
 */
export function ground(items: Extracted[], lines: Spoken[], speakerNames: string[]) {
  const said = ` ${squash(lines.map((l) => l.text).join(' '))} `;
  const known = new Set(speakerNames.map(squash));
  const grounded = items.filter((i) => squash(i.quote) && said.includes(` ${squash(i.quote)} `));
  return {
    dropped: items.length - grounded.length,
    items: grounded.map(({ time, ...item }): Item => {
      const owner = item.owner && squash(item.owner);
      const named = owner && (known.has(owner) || said.includes(` ${owner} `));
      return { ...item, owner: named ? item.owner : null, timeMs: parseClock(time)! };
    }),
  };
}

const cosine = (a: number[], b: number[]) => {
  const dot = a.reduce((sum, x, i) => sum + x * b[i]!, 0);
  return dot / Math.sqrt(a.reduce((s, x) => s + x * x, 0) * b.reduce((s, x) => s + x * x, 0));
};

const NEAR_MS = 2 * 60_000;
const SIMILAR = 0.85;

/**
 * Chunks overlap, so one commitment can be found twice. The same words, or similar ones
 * (by embedding) said within two minutes of each other by the same owner, are one item.
 * `embed` is optional: without it only the same words are merged.
 */
export async function mergeItems(items: Item[], embed?: (texts: string[]) => Promise<number[][]>) {
  const sorted = items.toSorted((a, b) => a.timeMs - b.timeMs);
  const vectors = embed ? await embed(sorted.map((i) => `clustering: ${i.task}`)) : undefined;
  const kept: { item: Item; vector?: number[] }[] = [];
  for (const [n, item] of sorted.entries()) {
    const vector = vectors?.[n];
    const twin = kept.find((k) => {
      const sameOwner = !k.item.owner || !item.owner || squash(k.item.owner) === squash(item.owner);
      const same = squash(k.item.task) === squash(item.task);
      const near = Math.abs(k.item.timeMs - item.timeMs) <= NEAR_MS;
      const alike = near && !!vector && !!k.vector && cosine(k.vector, vector) >= SIMILAR;
      return sameOwner && (same || alike);
    });
    if (!twin) {
      kept.push({ item, vector });
      continue;
    }
    // The first one stays; the other may know what it did not.
    twin.item.owner ??= item.owner;
    twin.item.dueDate ??= item.dueDate;
    twin.item.priority ??= item.priority;
  }
  return kept.map((k) => k.item);
}
