import { z } from 'zod';

export const clock = (ms: number) => new Date(ms).toISOString().slice(11, 19);

export const parseClock = (text: string) => {
  const [, h, m, s] = /^(\d{2,}):([0-5]\d):([0-5]\d)$/.exec(text) ?? [];
  return h === undefined ? null : ((Number(h) * 60 + Number(m)) * 60 + Number(s)) * 1000;
};

/** A time the model wrote, kept only if it lies inside the given span of the meeting. */
export const timeIn = (from: number, to: number) =>
  z.string().refine(
    (text) => {
      const ms = parseClock(text);
      return ms !== null && ms >= from && ms <= to;
    },
    `must be HH:MM:SS between ${clock(from)} and ${clock(to)}`,
  );
