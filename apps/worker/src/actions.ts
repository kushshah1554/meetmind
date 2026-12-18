import { z } from 'zod';
import type { Spoken } from './chunking.js';
import { dedupe, locate, squash } from './grounding.js';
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

export type Item = Omit<Extracted, 'time'> & { timeMs: number; verified: boolean };

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const DAY_MS = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * Small models get calendar sums wrong ("next Monday" came out as a Tuesday). When the
 * quote names a weekday or says tomorrow, the date has to agree with it, or it is redone
 * here: a weekday is its next occurrence after the meeting date.
 * shortcut: other phrasings ("end of month", "in two weeks") are left as the model wrote them.
 */
export function fixDue(due: string | null, quote: string, meetingDate: string) {
  if (!due) return due;
  const words = squash(quote).split(' ');
  const base = Date.parse(meetingDate);
  const weekday = WEEKDAYS.findIndex((d) => words.includes(d));
  if (weekday >= 0) {
    if (new Date(Date.parse(due)).getUTCDay() === weekday) return due;
    const ahead = ((weekday - new Date(base).getUTCDay() + 6) % 7) + 1;
    return iso(base + ahead * DAY_MS);
  }
  if (words.includes('tomorrow') && due !== iso(base + DAY_MS)) return iso(base + DAY_MS);
  return due;
}

/**
 * Checks each item against the transcript. A quote found there makes the item `verified`
 * and moves its time to where the quote was said; one that is not found marks it
 * unverified (the model made it up). An owner nobody in this part is called is cleared.
 */
export function ground(
  items: Extracted[],
  lines: Spoken[],
  speakerNames: string[],
  meetingDate: string,
) {
  const said = ` ${squash(lines.map((l) => l.text).join(' '))} `;
  const known = new Set(speakerNames.map(squash));
  return items.map(({ time, ...item }): Item => {
    const claimed = parseClock(time)!;
    const found = locate(item.quote, lines, claimed);
    const owner = item.owner && squash(item.owner);
    const named = owner && (known.has(owner) || said.includes(` ${owner} `));
    return {
      ...item,
      dueDate: fixDue(item.dueDate, item.quote, meetingDate),
      owner: named ? item.owner : null,
      timeMs: found ?? claimed,
      verified: found !== null,
    };
  });
}

/**
 * The same commitment found in overlapping chunks, by the same owner (or an unknown one),
 * is one item.
 */
export const mergeItems = (items: Item[], embed?: (texts: string[]) => Promise<number[][]>) =>
  dedupe(
    items,
    {
      text: (i) => i.task,
      compatible: (a, b) => !a.owner || !b.owner || squash(a.owner) === squash(b.owner),
      fill: (kept, other) => {
        kept.owner ??= other.owner;
        kept.dueDate ??= other.dueDate;
        kept.priority ??= other.priority;
      },
    },
    embed,
  );
