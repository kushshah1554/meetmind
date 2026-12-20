import * as chrono from 'chrono-node';

export type Filters = { from?: string; to?: string; people: string[]; tasksOnly: boolean };

const DAY = 24 * 3600_000;
const iso = (date: Date) => date.toISOString().slice(0, 10);
const utc = (year: number, month: number, day: number) => new Date(Date.UTC(year, month, day));

/** "this month", "last week", "past 3 days": spans, where the library gives a single point. */
function span(question: string, now: Date) {
  const today = utc(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const [y, m] = [today.getUTCFullYear(), today.getUTCMonth()];
  const monday = new Date(today.getTime() - ((today.getUTCDay() + 6) % 7) * DAY);

  const counted = /\b(?:last|past) (\d{1,3}) (day|week|month)s?\b/i.exec(question);
  if (counted) {
    const days =
      Number(counted[1]) * { day: 1, week: 7, month: 30 }[counted[2]!.toLowerCase() as 'day'];
    return { from: iso(new Date(today.getTime() - days * DAY)), to: iso(today) };
  }
  const named = /\b(this|last) (week|month|year)\b/i.exec(question);
  if (!named) return;
  const back = named[1]!.toLowerCase() === 'last' ? 1 : 0;
  const unit = named[2]!.toLowerCase();
  const [from, next] =
    unit === 'week'
      ? [
          new Date(monday.getTime() - back * 7 * DAY),
          new Date(monday.getTime() + (1 - back) * 7 * DAY),
        ]
      : unit === 'month'
        ? [utc(y, m - back, 1), utc(y, m - back + 1, 1)]
        : [utc(y - back, 0, 1), utc(y - back + 1, 0, 1)];
  return { from: iso(from), to: iso(new Date(next.getTime() - DAY)) };
}

/** A named day or month. Meetings are in the past, so that is where it is looked for. */
function named(question: string, now: Date) {
  for (const found of chrono.parse(question, now)) {
    const before = question.slice(0, found.index).toLowerCase();
    // "due by Friday" is about a deadline, not about when the meeting was.
    if (/\b(by|due|until|before|next)\s+$/.test(before)) continue;
    const { start } = found;
    const oneDay = start.isCertain('day') || start.isCertain('weekday');
    // "may" and "march" are also words, so a bare month needs "in" or the like.
    const month =
      start.isCertain('month') &&
      /\b(in|during|since|from)\s*$/.test(before + (/^in /i.test(found.text) ? 'in' : ''));
    if (found.text.toLowerCase() === 'now' || (!oneDay && !month)) continue;

    let date = start.date();
    if (date > now && !start.isCertain('year')) {
      date = start.isCertain('month')
        ? new Date(new Date(date).setFullYear(date.getFullYear() - 1))
        : new Date(date.getTime() - 7 * DAY);
    }
    if (oneDay) return { from: iso(date), to: iso(date) };
    const [y, m] = [date.getUTCFullYear(), date.getUTCMonth()];
    const last = iso(utc(y, m + 1, 0));
    return { from: iso(utc(y, m, 1)), to: /\bsince\s*$/.test(before) ? iso(now) : last };
  }
}

/** What a question says about when, who and what kind of thing, to narrow the search by. */
export function parseFilters(question: string, people: string[], now = new Date()): Filters {
  const lower = question.toLowerCase();
  return {
    ...(span(question, now) ?? named(question, now)),
    people: people.filter((name) => {
      // Speakers nobody has named yet are not names a person would ask about.
      if (/^SPEAKER_\d+$/.test(name)) return false;
      const at = lower.indexOf(name.toLowerCase());
      const letter = /[\p{L}\p{N}]/u;
      return (
        at >= 0 && !letter.test(lower[at - 1] ?? '') && !letter.test(lower[at + name.length] ?? '')
      );
    }),
    tasksOnly: /\b(commit(ted|ments?)?|promised?|action items?|tasks?|to-?dos?)\b/i.test(question),
  };
}
