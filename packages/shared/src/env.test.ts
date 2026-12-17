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

test('each LLM task can name its own provider, and needs that provider’s key', () => {
  const env = loadEnv({ ...example, LLM_SUMMARY: 'groq:openai/gpt-oss-20b', GROQ_API_KEY: 'k' });
  assert.deepEqual(env.LLM, {
    extract: { provider: 'ollama', model: undefined },
    summary: { provider: 'groq', model: 'openai/gpt-oss-20b' },
  });
  assert.throws(() => loadEnv({ ...example, LLM_PROVIDER: 'gemini' }), /GEMINI_API_KEY/);
});
