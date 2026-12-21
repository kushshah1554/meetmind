import { expect, test } from 'vitest';
import { actionsSchema, fixDue, ground, type Item, mergeItems } from './actions.js';
import type { Spoken } from './chunking.js';
import { locate } from './grounding.js';

const line = (startMs: number, speaker: string, text: string): Spoken => ({
  startMs,
  endMs: startMs + 4000,
  speaker,
  text,
});
const lines = [
  line(10_000, 'Priya', "I'll send the deck by Monday."),
  line(20_000, 'Sam', 'Lee, can you book the room? Sure.'),
];
const raw = (over = {}) => ({
  task: 'Send the deck',
  owner: 'Priya',
  dueDate: '2026-12-21',
  priority: null,
  time: '00:00:10',
  quote: "I'll send the deck by Monday",
  ...over,
});

test('a quote in the transcript verifies the item and moves it to where it was said', () => {
  const items = ground(
    [
      raw(),
      raw({ quote: 'We will hire ten people' }), // made up
      raw({ quote: 'Lee, can you book the room', owner: 'Lee', time: '00:00:10' }), // wrong time
      raw({ quote: "I'll send the deck by Monday", owner: 'Zed' }), // nobody called Zed
    ],
    lines,
    ['Priya', 'Sam'],
    '2026-12-18',
  );
  expect(items.map((i) => [i.verified, i.owner, i.timeMs])).toEqual([
    [true, 'Priya', 10_000],
    [false, 'Priya', 10_000],
    [true, 'Lee', 20_000],
    [true, null, 10_000],
  ]);
});

test('a quote is found only if most of its word pairs are there', () => {
  const near = [
    line(0, 'A', 'ok'),
    line(5000, 'A', 'so we all agreed to launch the new product on the fifteenth of January'),
  ];
  // One word dropped, still found, and the time is where it was said.
  expect(
    locate('so we agreed to launch the new product on the fifteenth of January', near, 0),
  ).toBe(5000);
  expect(locate('we agreed to ship the old product on the sixteenth of March', near, 0)).toBeNull();
  expect(locate('launch', near, 0)).toBe(5000);
  expect(locate('', near, 0)).toBeNull();
});

test('a quote in Hindi or Nepali is checked word by word, not letter by letter', () => {
  const said = [line(7000, 'A', 'हम रिपोर्ट शुक्रवार तक भेजें और बजट देखें')];
  expect(locate('रिपोर्ट शुक्रवार तक भेजें', said, 0)).toBe(7000);
  // A different word that differs only by a vowel sign, so it was not said.
  expect(locate('और बजट देखें', said, 0)).toBe(7000);
  expect(locate('और बजट दिखें', said, 0)).toBeNull();
});

test('a deadline must be a real date from the meeting date on', () => {
  const { shape } = actionsSchema(0, 60_000, '2026-12-18');
  const ok = (dueDate: string | null) =>
    actionsSchema(0, 60_000, '2026-12-18').safeParse({ items: [raw({ dueDate })] }).success;
  expect(shape).toBeDefined();
  expect([ok('2026-12-21'), ok(null), ok('2026-12-18')]).toEqual([true, true, true]);
  expect([ok('2025-12-21'), ok('2026-02-30'), ok('Monday'), ok('2031-01-01')]).toEqual([
    false,
    false,
    false,
    false,
  ]);
  const late = actionsSchema(0, 60_000, '2026-12-18').safeParse({
    items: [raw({ time: '00:09:00' })],
  });
  expect(late.success).toBe(false);
});

const item = (over: Partial<Item>): Item => ({
  task: 'Send the deck',
  owner: null,
  dueDate: null,
  priority: null,
  timeMs: 0,
  quote: 'q',
  verified: true,
  ...over,
});

test('the same commitment found twice is one item, and keeps what each knew', async () => {
  // Same words, whatever the case or punctuation, even far apart.
  const same = await mergeItems([
    item({ task: 'Send the deck.', owner: 'Priya', timeMs: 10_000 }),
    item({ task: 'send the DECK', dueDate: '2026-12-21', timeMs: 900_000 }),
  ]);
  expect(same).toEqual([
    item({ task: 'Send the deck.', owner: 'Priya', dueDate: '2026-12-21', timeMs: 10_000 }),
  ]);

  // Similar by embedding counts only when said close together by the same owner.
  const vectors: Record<string, number[]> = {
    'clustering: Send the deck': [1, 0],
    'clustering: Email the slides': [0.99, 0.1],
    'clustering: Book a room': [0, 1],
  };
  const embed = async (texts: string[]) => texts.map((t) => vectors[t]!);
  const merged = await mergeItems(
    [
      item({ task: 'Send the deck', timeMs: 0 }),
      item({ task: 'Email the slides', timeMs: 60_000 }),
      item({ task: 'Book a room', timeMs: 70_000 }),
      item({ task: 'Email the slides', owner: 'Sam', timeMs: 80_000 }),
    ],
    embed,
  );
  expect(merged.map((i) => i.task)).toEqual(['Send the deck', 'Book a room']);
  expect(merged[0]!.owner).toBe('Sam');
  const far = await mergeItems(
    [
      item({ task: 'Send the deck', timeMs: 0 }),
      item({ task: 'Email the slides', timeMs: 600_000 }),
    ],
    embed,
  );
  expect(far).toHaveLength(2);
});

test('a deadline must agree with the weekday or "tomorrow" in the quote', () => {
  // The meeting was on Friday 2026-12-18.
  const fix = (due: string | null, quote: string) => fixDue(due, quote, '2026-12-18');
  expect(fix('2026-12-22', 'I can start working next Monday.')).toBe('2026-12-21'); // was a Tuesday
  expect(fix('2026-12-21', 'I can start working next Monday.')).toBe('2026-12-21');
  expect(fix('2026-12-25', 'by Friday')).toBe('2026-12-25'); // right weekday: kept
  expect(fix('2026-12-20', 'Ill send it tomorrow')).toBe('2026-12-19');
  expect(fix('2026-12-30', 'by the end of the month')).toBe('2026-12-30'); // nothing to check against
  expect(fix(null, 'next Monday')).toBeNull();
});
