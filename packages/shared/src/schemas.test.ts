import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createMeetingSchema,
  createShareSchema,
  editActionItemSchema,
  emailSchema,
  MAX_UPLOAD_BYTES,
  searchQuerySchema,
  tokenSchema,
  trackerQuerySchema,
  uploadTypeFor,
} from './index.ts';

const ok = (schema: { safeParse(v: unknown): { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

test('a file type is known by its extension, and names cannot reach object properties', () => {
  assert.equal(uploadTypeFor('Standup.MP3'), 'audio/mpeg');
  assert.equal(uploadTypeFor('notes.exe'), undefined);
  assert.equal(uploadTypeFor('noextension'), undefined);
  // Inherited names must not count as extensions.
  assert.equal(uploadTypeFor('a.constructor'), undefined);
  assert.equal(uploadTypeFor('a.__proto__'), undefined);
});

test('an upload must be a known type and a size that fits', () => {
  assert.ok(ok(createMeetingSchema, { filename: 'a.mp3', size: 1 }));
  assert.ok(!ok(createMeetingSchema, { filename: 'a.mp3', size: 0 }));
  assert.ok(!ok(createMeetingSchema, { filename: 'a.mp3', size: MAX_UPLOAD_BYTES + 1 }));
  assert.ok(!ok(createMeetingSchema, { filename: 'a.exe', size: 1 }));
  assert.ok(!ok(createMeetingSchema, { filename: `${'a'.repeat(256)}.mp3`, size: 1 }));
});

test('an email subject is one line, so it cannot add headers', () => {
  assert.ok(ok(emailSchema, { subject: 'Recap', body: 'Hi' }));
  assert.ok(!ok(emailSchema, { subject: 'a\r\nBcc: x@evil.test', body: 'Hi' }));
  assert.ok(!ok(emailSchema, { subject: ' ', body: 'Hi' }));
  assert.ok(!ok(emailSchema, { subject: 'a', body: 'x'.repeat(20_001) }));
});

test('an action item edit takes real dates and non-empty tasks, and may clear its owner', () => {
  assert.ok(ok(editActionItemSchema, { owner: null, dueDate: null, status: 'done' }));
  assert.ok(!ok(editActionItemSchema, { task: '  ' }));
  assert.ok(!ok(editActionItemSchema, { dueDate: '2026-02-30' }));
  assert.ok(!ok(editActionItemSchema, { status: 'later' }));
});

test('a share link lasts a whole number of days, from 1 to 30', () => {
  for (const days of [1, 30]) assert.ok(ok(createShareSchema, { days, hideAudio: false }));
  for (const days of [0, 31, 1.5]) assert.ok(!ok(createShareSchema, { days, hideAudio: false }));
});

test('a token has a sensible size', () => {
  assert.ok(ok(tokenSchema, { token: 'x'.repeat(43) }));
  assert.ok(!ok(tokenSchema, { token: 'short' }));
  assert.ok(!ok(tokenSchema, { token: 'x'.repeat(101) }));
});

test('tracker and search queries have defaults and read booleans from text', () => {
  assert.deepEqual(trackerQuerySchema.parse({}), { status: 'open', mine: true });
  assert.equal(trackerQuerySchema.parse({ mine: 'false' }).mine, false);
  assert.ok(!ok(trackerQuerySchema, { status: 'overdue' }));
  assert.equal(searchQuerySchema.parse({ q: ' budget ' }).q, 'budget');
  assert.ok(!ok(searchQuerySchema, { q: '   ' }));
});
