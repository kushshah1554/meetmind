import type { TrackedItem } from '@meetmind/shared';
import { expect, test } from 'vitest';
import { hashToken, newToken } from './services/tokens.js';
import { toCsv, toIcs } from './services/tracker-export.js';

const item = (over: Partial<TrackedItem> = {}): TrackedItem => ({
  id: 'i1',
  meetingId: 'm1',
  meetingTitle: 'Sync',
  task: 'Send the deck',
  owner: 'Ada',
  dueDate: '2026-12-31',
  priority: null,
  status: 'open',
  timeMs: null,
  quote: null,
  ...over,
});

test('a CSV cell that looks like a formula is kept as text, and quotes are doubled', () => {
  const csv = toCsv([
    item({ task: '=SUM(A1)' }),
    item({ task: '@cmd' }),
    item({ task: 'say "hi", then go' }),
  ]);
  expect(csv.startsWith('\uFEFF"Task"')).toBe(true);
  expect(csv).toContain(`"'=SUM(A1)"`);
  expect(csv).toContain(`"'@cmd"`);
  expect(csv).toContain('"say ""hi"", then go"');
  expect(csv.endsWith('\r\n')).toBe(true);
});

test('calendar lines are at most 75 bytes, even with accents, and unfold to the original', () => {
  const task = 'é'.repeat(120);
  const ics = toIcs([item({ task })], new Date('2026-12-01T10:00:00Z'));
  const lines = ics.split('\r\n');
  for (const line of lines) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
  const unfolded = ics.replaceAll('\r\n ', '');
  expect(unfolded).toContain(`SUMMARY:${task}`);
  expect(unfolded).toContain('DTSTAMP:20261201T100000Z');
  expect(unfolded).toContain('UID:i1@meetmind');
});

test('calendar text escapes separators and skips items without a day', () => {
  const ics = toIcs([
    item({ task: 'a, b; c\\d\ne' }),
    item({ id: 'i2', dueDate: null }),
    item({ id: 'i3', status: 'done' }),
  ]);
  expect(ics).toContain('SUMMARY:a\\, b\\; c\\\\d\\ne\r\n');
  expect(ics).toContain('SUMMARY:[done] Send the deck');
  expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(2);
  expect(ics).not.toContain('UID:i2@meetmind');
});

test('tokens are stored only as hashes, and expire when asked', () => {
  const a = newToken(7);
  const b = newToken(7);
  expect(a.token).not.toBe(b.token);
  expect(a.token).toMatch(/^[\w-]{40,}$/);
  expect(a.tokenHash).toBe(hashToken(a.token));
  expect(a.tokenHash).toMatch(/^[0-9a-f]{64}$/);
  expect(a.tokenHash).not.toContain(a.token);
  const days = (a.expiresAt.getTime() - Date.now()) / 86_400_000;
  expect(days).toBeGreaterThan(6.99);
  expect(days).toBeLessThanOrEqual(7);
});
