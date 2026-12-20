export type Expected = { meetings: string[]; startMs: number; endMs: number };
type Result = { meetingId: string; kind: string; startMs: number | null; endMs: number | null };

/** The position, from 1, of the first result covering the answer's moment; 0 if none does. */
export const firstCorrect = (results: Result[], expected: Expected) =>
  results.findIndex(
    (r) =>
      // A summary spans its whole meeting, so it would count for every question about it.
      r.kind !== 'summary' &&
      expected.meetings.includes(r.meetingId) &&
      r.startMs !== null &&
      r.startMs <= expected.endMs &&
      (r.endMs ?? r.startMs) >= expected.startMs,
  ) + 1;

/** Hit@5 and mean reciprocal rank over the ranks `firstCorrect` gave. */
export const score = (ranks: number[]) => ({
  hitAt5: ranks.filter((rank) => rank >= 1 && rank <= 5).length / ranks.length,
  mrr: ranks.reduce((sum, rank) => sum + (rank ? 1 / rank : 0), 0) / ranks.length,
});
