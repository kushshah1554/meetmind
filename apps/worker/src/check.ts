import { z } from 'zod';
import type { Item } from './actions.js';
import type { Spoken } from './chunking.js';

export const CHECK = 'action-check.v1';

const BATCH = 8;
const BEFORE = 5;
const AFTER = 6;

// `why` is not used: having to say it first makes the verdict a considered one. The length is
// in the schema because a small model otherwise stops after the first item.
const verdictsFor = (items: number) =>
  z.object({
    verdicts: z
      .array(z.object({ item: z.number().int(), why: z.string(), keep: z.boolean() }))
      .min(items)
      .max(items),
  });
type Verdicts = ReturnType<typeof verdictsFor>;

/**
 * A second look at each item, next to what was said around it. The first pass finds nearly
 * every commitment but also ideas and small talk; those become unverified, and so not shown.
 * An item without a verdict is kept. See evals/CHANGELOG.md for what this gains.
 */
export async function checkItems(
  items: Item[],
  spoken: Spoken[],
  ask: (prompt: string, schema: Verdicts) => Promise<z.infer<Verdicts>>,
) {
  const checked: Item[] = [];
  for (let i = 0; i < items.length; i += BATCH) {
    const batch = items.slice(i, i + BATCH);
    const shown = batch.map((item, n) => {
      const at = Math.max(
        0,
        spoken.findLastIndex((s) => s.startMs <= item.timeMs),
      );
      const from = Math.max(0, at - BEFORE);
      const lines = spoken
        .slice(from, at + AFTER + 1)
        .map((s, j) => `${from + j === at ? '>>' : '  '} ${s.speaker ?? 'Someone'}: ${s.text}`);
      return [`${n + 1}. Task: ${item.task}`, ...lines].join('\n');
    });
    const answer = await ask(shown.join('\n\n'), verdictsFor(batch.length));
    const refused = new Set(answer.verdicts.filter((v) => !v.keep).map((v) => v.item));
    checked.push(
      ...batch.map((item, n) => (refused.has(n + 1) ? { ...item, verified: false } : item)),
    );
  }
  return checked;
}
