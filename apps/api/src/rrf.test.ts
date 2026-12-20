import { expect, test } from 'vitest';
import { fuse } from './services/rrf.js';

test('an id found by both searches beats ids found by one, whatever the order', () => {
  // a: ranks 1 and 2, c: ranks 3 and 1, b: rank 2 in one list only.
  expect(fuse(['a', 'b', 'c'], ['c', 'a'])).toEqual(['a', 'c', 'b']);
});

test('one list keeps its order, and no list gives nothing', () => {
  expect(fuse(['x', 'y', 'z'])).toEqual(['x', 'y', 'z']);
  expect(fuse([], [])).toEqual([]);
  expect(fuse()).toEqual([]);
});

test('only ranks count: a long list cannot drown a short one', () => {
  const long = Array.from({ length: 100 }, (_, i) => `n${i}`);
  expect(fuse(long, ['only'])[0]).toBe('n0'); // rank 1 in one list ties rank 1 in the other
  expect(fuse(long, ['only']).indexOf('only')).toBe(1);
});
