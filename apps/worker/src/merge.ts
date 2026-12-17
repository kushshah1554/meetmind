import type { Segment, Word } from './providers.js';

const middle = (x: { startMs: number; endMs: number }) => (x.startMs + x.endMs) / 2;
const bare = (word: string) => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** The segment cut down to `keep`, a run of its words. */
export function cut(segment: Segment, keep: Word[]): Segment | null {
  if (!keep.length) return null;
  if (keep.length === segment.words.length) return segment;
  // The segment's text has punctuation that the words may lack, so cut the text if it lines up.
  const tokens = segment.text.split(/\s+/);
  const first = segment.words.indexOf(keep[0]!);
  const source =
    tokens.length === segment.words.length
      ? tokens.slice(first, first + keep.length)
      : keep.map((w) => w.word);
  return {
    ...segment,
    startMs: keep[0]!.startMs,
    endMs: keep.at(-1)!.endMs,
    text: source.join(' '),
    words: keep,
  };
}

/**
 * Joins the transcripts of overlapping chunks. The middle of each overlap is the border:
 * words before it come from the earlier chunk, words after it from the later one, where
 * neither is at the very edge of its audio.
 */
export function mergeParts(
  parts: { offsetMs: number; segments: Segment[] }[],
  overlapMs: number,
): Segment[] {
  const merged: Segment[] = [];
  for (const [i, part] of parts.entries()) {
    const from = i ? part.offsetMs + overlapMs / 2 : -Infinity;
    const next = parts[i + 1];
    const to = next ? next.offsetMs + overlapMs / 2 : Infinity;
    const inside = (x: { startMs: number; endMs: number }) => middle(x) >= from && middle(x) < to;

    let atBorder = i > 0;
    for (const segment of part.segments) {
      if (!segment.words.length) {
        if (inside(segment)) merged.push(segment);
        continue;
      }
      let keep = segment.words.filter(inside);
      // The two chunks can time one word slightly differently, putting it on both sides.
      const last = merged.at(-1)?.words.at(-1);
      if (atBorder && keep[0] && last) {
        const repeated =
          bare(keep[0].word) === bare(last.word) && Math.abs(keep[0].startMs - last.startMs) < 500;
        if (repeated) keep = keep.slice(1);
        atBorder = false;
      }
      const result = cut(segment, keep);
      if (result) merged.push(result);
    }
  }
  return merged;
}
