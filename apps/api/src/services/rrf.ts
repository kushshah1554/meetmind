/**
 * Reciprocal Rank Fusion: each id scores the sum of 1 / (60 + rank) over the lists it is in.
 * Only ranks are used, because the searches' own scores are on different scales.
 */
export function fuse(...lists: string[][]) {
  const scores = new Map<string, number>();
  for (const list of lists) {
    list.forEach((id, i) => scores.set(id, (scores.get(id) ?? 0) + 1 / (60 + i + 1)));
  }
  return [...scores].sort(([, a], [, b]) => b - a).map(([id]) => id);
}
