import { expect, test } from 'vitest';
import { chunkTranscript, FOR_SEARCH, renderLine, type Spoken, toLines } from './chunking.js';
import { estimateTokens } from '@meetmind/llm';
import { locate } from './grounding.js';

const say = (startMs: number, speaker: string | null, text: string): Spoken => ({
  startMs,
  endMs: startMs + 4000,
  speaker,
  text,
});

test('renders timestamped lines, joining a sentence split across segments', () => {
  const lines = toLines([
    say(751_000, 'Priya', "We'll ship the beta"),
    say(755_000, 'Priya', 'on Friday.'),
    say(759_000, 'Priya', 'Agreed?'),
    say(763_000, 'Sam', 'Yes'),
    say(3_767_000, null, ' and\nmore. '),
  ]);
  expect(lines.map(renderLine)).toEqual([
    "[00:12:31] Priya: We'll ship the beta on Friday.",
    '[00:12:39] Priya: Agreed?',
    '[00:12:43] Sam: Yes',
    '[01:02:47] and more.',
  ]);
  expect(lines[0]!.endMs).toBe(759_000);
});

/** 90 minutes: a segment every 5 s, turns of 1 to 7, every third sentence split in two. */
const meeting = Array.from({ length: 1080 }, (_, i) =>
  say(
    i * 5000,
    ['Priya', 'Sam', 'Lee'][Math.floor(i / 4 + Math.sin(i)) % 3] ?? 'Ana',
    `Point ${i} is about the budget and the dates we agreed for it${i % 3 ? '.' : ','}`,
  ),
);
const tokens = (lines: Spoken[]) => estimateTokens(lines.map(renderLine).join('\n'));

test('a 90-minute meeting loses nothing, and chunks overlap a little', () => {
  const lines = toLines(meeting);
  const chunks = chunkTranscript(meeting);
  expect(chunks.length).toBeGreaterThan(5);
  expect(chunkTranscript(meeting)).toEqual(chunks);

  const rebuilt = [...chunks[0]!.lines];
  chunks.slice(1).forEach((chunk, i) => {
    const before = chunks[i]!.lines;
    // What is repeated is exactly the end of the previous chunk.
    const repeated = chunk.lines.findIndex((l) => l.startMs > before.at(-1)!.startMs);
    expect(repeated).toBeGreaterThan(0);
    expect(chunk.lines.slice(0, repeated)).toEqual(before.slice(-repeated));
    expect(tokens(chunk.lines.slice(0, repeated))).toBeLessThanOrEqual(150);
    rebuilt.push(...chunk.lines.slice(repeated));
    // The new part starts with a different speaker.
    expect(chunk.lines[repeated]!.speaker).not.toBe(before.at(-1)!.speaker);
  });
  expect(rebuilt).toEqual(lines);
  expect(rebuilt.map((l) => l.text).join(' ')).toBe(meeting.map((s) => s.text).join(' '));

  for (const [i, chunk] of chunks.entries()) {
    expect(tokens(chunk.lines)).toBeLessThanOrEqual(2500);
    if (i < chunks.length - 1) expect(tokens(chunk.lines)).toBeGreaterThanOrEqual(1500);
  }
});

test('one long turn, and speech without punctuation, still splits', () => {
  const monologue = Array.from({ length: 900 }, (_, i) =>
    say(i * 5000, null, `word ${i} and then another thing we should look at`),
  );
  const chunks = chunkTranscript(monologue);
  expect(chunks.length).toBeGreaterThan(1);
  for (const chunk of chunks) expect(tokens(chunk.lines)).toBeLessThanOrEqual(2900);
  const seen = new Set(chunks.flatMap((c) => c.text.match(/word \d+/g)!));
  expect(seen.size).toBe(900);
  expect(chunkTranscript([])).toEqual([]);
});

test('a short first line before a very long one does not hang', () => {
  const at = (startMs: number, text: string) => ({
    startMs,
    endMs: startMs + 1,
    text,
    speaker: 'A',
  });
  const chunks = chunkTranscript([at(0, 'Hi.'), at(1, `${'word '.repeat(900)}end.`)], FOR_SEARCH);
  expect(chunks.map((c) => c.lines.length)).toEqual([1, 2]);
});

test('a quote is timed by its own segment, not by the start of the line it was joined into', () => {
  const say = (startMs: number, text: string) => ({
    startMs,
    endMs: startMs + 9,
    text,
    speaker: 'A',
  });
  const lines = toLines([say(0, 'so we were talking'), say(90_000, 'and I will send the report')]);
  expect(lines).toHaveLength(1);
  expect(locate('I will send the report', lines, 0)).toBe(90_000);
});
