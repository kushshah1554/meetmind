import { expect, test } from 'vitest';
import { mergeParts } from './merge.js';
import type { Segment } from './providers.js';

/** A segment with one 400 ms word starting at each time. */
const segment = (words: [number, string][]): Segment => ({
  startMs: words[0]![0],
  endMs: words.at(-1)![0] + 400,
  text: words.map(([, w]) => w).join(' '),
  confidence: 1,
  words: words.map(([startMs, word]) => ({ startMs, endMs: startMs + 400, word })),
});
const textOf = (segments: Segment[]) => segments.map((s) => s.text).join(' ');

test('words heard by both chunks appear once, in order, with meeting times', () => {
  const merged = mergeParts(
    [
      {
        offsetMs: 0,
        segments: [
          segment([
            [596_000, 'We'],
            [597_400, 'will'],
            [598_000, 'review'],
            [599_000, 'the'],
            [599_500, 'bud-'],
          ]),
        ],
      },
      {
        offsetMs: 597_000,
        segments: [
          segment([
            [597_450, 'will'],
            [598_050, 'review,'],
          ]),
          segment([
            [599_050, 'the'],
            [599_550, 'budget.'],
          ]),
        ],
      },
    ],
    3_000,
  );
  // The border is at 598.5 s.
  expect(textOf(merged)).toBe('We will review the budget.');
  expect(merged.map((s) => [s.startMs, s.endMs])).toEqual([
    [596_000, 598_400],
    [599_050, 599_950],
  ]);
});

test('a word timed on both sides of the border is not doubled, and punctuation survives', () => {
  const first = segment([
    [1000, 'Hello'],
    [2250, 'there'],
  ]); // middle 2450: before the border at 2500
  const second = segment([
    [2350, 'there'],
    [3000, 'friend'],
    [3600, 'bye'],
  ]); // 'there' middle 2550: after it
  second.text = 'there, friend! Bye.';
  const merged = mergeParts(
    [
      { offsetMs: 0, segments: [first] },
      { offsetMs: 1000, segments: [second] },
    ],
    3000,
  );
  expect(textOf(merged)).toBe('Hello there friend! Bye.');
});

test('one chunk is left as it is, including segments without word times', () => {
  const silentWords = { startMs: 0, endMs: 1000, text: 'Hm.', confidence: 1, words: [] };
  expect(mergeParts([{ offsetMs: 0, segments: [silentWords] }], 3000)).toEqual([silentWords]);
});
