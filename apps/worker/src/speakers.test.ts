import { expect, test } from 'vitest';
import type { Segment } from './providers.js';
import { assignSpeakers } from './speakers.js';

const segment = (startMs: number, text: string): Segment => ({
  startMs,
  endMs: startMs + text.split(' ').length * 1000,
  text,
  confidence: 1,
  words: text.split(' ').map((word, i) => ({
    startMs: startMs + i * 1000,
    endMs: startMs + i * 1000 + 900,
    word: word.replace(/[^a-z]/gi, ''),
  })),
});
const turn = (startMs: number, endMs: number, speaker: string) => ({ startMs, endMs, speaker });

test('splits where the voice changes, keeps punctuation, numbers people as they speak', () => {
  const result = assignSpeakers(
    [segment(0, 'Can you? Yes, Friday.'), segment(5000, 'Good.'), segment(9000, 'Bye.')],
    [turn(0, 1900, 'B'), turn(2000, 4000, 'A'), turn(5000, 6000, 'C')],
  );
  expect(result.map((s) => [s.speaker, s.startMs, s.text])).toEqual([
    ['SPEAKER_00', 0, 'Can you?'],
    ['SPEAKER_01', 2000, 'Yes, Friday.'],
    ['SPEAKER_02', 5000, 'Good.'],
    [null, 9000, 'Bye.'], // nobody was heard then
  ]);
});

test('uses the longest overlap, and a word between turns follows its neighbour', () => {
  const result = assignSpeakers(
    [segment(0, 'one two three')],
    [turn(0, 700, 'A'), turn(700, 900, 'B'), turn(2000, 3000, 'A')],
  );
  expect(result.map((s) => [s.speaker, s.text])).toEqual([['SPEAKER_00', 'one two three']]);
});
