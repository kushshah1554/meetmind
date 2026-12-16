import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseEnv } from 'node:util';
import { loadEnv } from './env.ts';

const example = parseEnv(
  readFileSync(new URL('../../../.env.example', import.meta.url), 'utf8'),
) as Record<string, string>;

test('.env.example is valid', () => {
  assert.equal(loadEnv(example).API_PORT, 4000);
});

test('names every missing or invalid variable without leaking values', () => {
  const bad = { ...example, DATABASE_URL: undefined, REDIS_URL: 'http://hunter2' };
  assert.throws(
    () => loadEnv(bad),
    ({ message }: Error) =>
      message.includes('DATABASE_URL') &&
      message.includes('REDIS_URL') &&
      !message.includes('hunter2'),
  );
});
