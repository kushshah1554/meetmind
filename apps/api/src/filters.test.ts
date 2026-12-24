import { expect, test } from 'vitest';
import { parseFilters } from './services/filters.js';

const now = new Date('2026-12-20T12:00:00Z'); // a Sunday
const dates = (question: string) => {
  const { from, to } = parseFilters(question, [], now);
  return from && `${from}..${to}`;
};

test('dates in a question become a range in the past', () => {
  expect(dates('this month')).toBe('2026-12-01..2026-12-31');
  expect(dates('what happened last week?')).toBe('2026-12-07..2026-12-13');
  expect(dates('last month')).toBe('2026-11-01..2026-11-30');
  expect(dates('in the past 2 weeks')).toBe('2026-12-06..2026-12-20');
  expect(dates('discussed in November')).toBe('2026-11-01..2026-11-30');
  expect(dates('yesterday')).toBe('2026-12-19..2026-12-19');
  expect(dates('the call on 3 March')).toBe('2026-03-03..2026-03-03');
  for (const none of ['what may we do now', 'we march on', 'what is due by Friday?']) {
    expect(dates(none)).toBeUndefined();
  }
});

test('people are matched as whole words, and commitments are recognised', () => {
  const people = ['Ramesh', 'Ram', 'SPEAKER_00'];
  expect(parseFilters('What did ramesh commit to? SPEAKER_00', people, now)).toMatchObject({
    people: ['Ramesh'],
    tasksOnly: true,
  });
  // The first "ram" is inside another word; the second is the person.
  expect(parseFilters('Is the program what Ram wanted?', people, now).people).toEqual(['Ram']);
  expect(parseFilters('What about the budget?', people, now).tasksOnly).toBe(false);
});
