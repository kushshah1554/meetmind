import { expect, test } from 'vitest';
import { firstCorrect, score } from './services/retrieval-metrics.js';

test('a result counts when it covers the moment in the right meeting', () => {
  const at = (meetingId: string, startMs: number, endMs: number, kind = 'transcript') => ({
    meetingId,
    kind,
    startMs,
    endMs,
  });
  const expected = { meetings: ['a'], startMs: 10, endMs: 20 };
  const results = [at('a', 0, 99, 'summary'), at('b', 10, 20), at('a', 21, 30), at('a', 0, 10)];
  expect(firstCorrect(results, expected)).toBe(4);
  expect(firstCorrect(results.slice(0, 3), expected)).toBe(0);
  expect(score([1, 4, 8, 0])).toEqual({ hitAt5: 0.5, mrr: (1 + 0.25 + 0.125) / 4 });
});
