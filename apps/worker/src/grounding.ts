import type { Spoken } from './chunking.js';

/**
 * Lower case, letters and digits only: "Send the report!" and "send the  report" match.
 * Marks stay, or the vowel signs of Hindi and Nepali would cut every word into pieces.
 */
export const squash = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();

const FUZZY = 0.8;
const pairs = (words: string[]) => words.slice(1).map((w, i) => `${words[i]} ${w}`);

/**
 * Where in these lines was the quote said? A model copies word for word, but may drop a
 * filler or fix a stutter, so a quote counts if 80% of its word pairs are there.
 * Returns the start time of the segment it begins in (the closest to `aroundMs` if it
 * could be several), or null when the transcript does not back it up.
 */
export function locate(quote: string, lines: Spoken[], aroundMs: number): number | null {
  const want = squash(quote).split(' ').filter(Boolean);
  if (!want.length) return null;
  // A joined line can last minutes, so each word keeps the time of its own segment.
  const segments = lines.flatMap((l) => l.parts ?? [l]);
  const words = segments.flatMap((l) =>
    squash(l.text)
      .split(' ')
      .filter(Boolean)
      .map((w) => ({ w, ms: l.startMs })),
  );
  // Too short for pairs: the words must follow each other exactly.
  const exact = want.length < 3;
  const wanted = exact ? [want.join(' ')] : pairs(want);
  let best: { score: number; gap: number; ms: number } | undefined;
  for (let p = 0; p < words.length; p++) {
    // It starts at one of its first two words (the model may drop the very first).
    if (!want.slice(0, 2).includes(words[p]!.w)) continue;
    const window = words.slice(p, p + want.length + (exact ? 0 : 2)).map((x) => x.w);
    const have = new Set(exact ? [window.slice(0, want.length).join(' ')] : pairs(window));
    const score = wanted.filter((pair) => have.has(pair)).length / wanted.length;
    const gap = Math.abs(words[p]!.ms - aroundMs);
    if (score >= FUZZY && (!best || score > best.score || (score === best.score && gap < best.gap)))
      best = { score, gap, ms: words[p]!.ms };
  }
  return best?.ms ?? null;
}

const cosine = (a: number[], b: number[]) => {
  const dot = a.reduce((sum, x, i) => sum + x * b[i]!, 0);
  return dot / Math.sqrt(a.reduce((s, x) => s + x * x, 0) * b.reduce((s, x) => s + x * x, 0));
};

const NEAR_MS = 2 * 60_000;
const SIMILAR = 0.85;

/**
 * Chunks overlap, so one thing can be found twice. The same words, or similar ones (by
 * embedding) said within two minutes of each other, are one item; `compatible` says
 * whether two items may be the same one at all. The first stays and `fill` lets it
 * take what only the other knew. `embed` is optional: without it only same words merge.
 */
export async function dedupe<T extends { timeMs: number }>(
  items: T[],
  how: {
    text: (item: T) => string;
    compatible: (a: T, b: T) => boolean;
    fill: (kept: T, other: T) => void;
  },
  embed?: (texts: string[]) => Promise<number[][]>,
) {
  const sorted = items.toSorted((a, b) => a.timeMs - b.timeMs);
  const vectors = embed ? await embed(sorted.map((i) => `clustering: ${how.text(i)}`)) : undefined;
  const kept: { item: T; vector?: number[] }[] = [];
  for (const [n, item] of sorted.entries()) {
    const vector = vectors?.[n];
    const twin = kept.find((k) => {
      const same = squash(how.text(k.item)) === squash(how.text(item));
      const near = Math.abs(k.item.timeMs - item.timeMs) <= NEAR_MS;
      const alike = near && !!vector && !!k.vector && cosine(k.vector, vector) >= SIMILAR;
      return how.compatible(k.item, item) && (same || alike);
    });
    if (twin) how.fill(twin.item, item);
    else kept.push({ item, vector });
  }
  return kept.map((k) => k.item);
}
