import { cut } from './merge.js';
import type { Segment } from './providers.js';

/** A stretch of the meeting in which one voice speaks. */
export type Turn = { startMs: number; endMs: number; speaker: string };
export type Labelled = Segment & { speaker: string | null };

/** Whoever talks for the longest part of this stretch of time, if anyone. */
function speakerDuring({ startMs, endMs }: { startMs: number; endMs: number }, turns: Turn[]) {
  const time = new Map<string, number>();
  for (const turn of turns) {
    const overlap = Math.min(endMs, turn.endMs) - Math.max(startMs, turn.startMs);
    if (overlap > 0) time.set(turn.speaker, (time.get(turn.speaker) ?? 0) + overlap);
  }
  return [...time].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/**
 * Gives every segment a speaker, splitting it where the voice changes between two words.
 * Labels are renumbered SPEAKER_00, SPEAKER_01, ... in the order people first speak.
 */
export function assignSpeakers(segments: Segment[], turns: Turn[]): Labelled[] {
  const result: Labelled[] = [];
  for (const segment of segments) {
    if (!segment.words.length) {
      result.push({ ...segment, speaker: speakerDuring(segment, turns) });
      continue;
    }
    const heard = segment.words.map((w) => speakerDuring(w, turns));
    // A word in a gap between turns goes with the words around it.
    let previous = heard.find((s) => s !== null) ?? null;
    const speakers = heard.map((s) => (previous = s ?? previous));
    let from = 0;
    for (let i = 1; i <= speakers.length; i++) {
      if (i < speakers.length && speakers[i] === speakers[from]) continue;
      const piece = cut(segment, segment.words.slice(from, i))!;
      result.push({ ...piece, speaker: speakers[from]! });
      from = i;
    }
  }
  const labels = new Map<string, string>();
  for (const s of result) {
    if (s.speaker === null) continue;
    if (!labels.has(s.speaker)) {
      labels.set(s.speaker, `SPEAKER_${String(labels.size).padStart(2, '0')}`);
    }
    s.speaker = labels.get(s.speaker)!;
  }
  return result;
}
