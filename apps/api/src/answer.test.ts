import { expect, test } from 'vitest';
import { answerService } from './services/answer.js';

test('an excerpt that does not fit is skipped, and the rest are numbered without gaps', async () => {
  let prompt = '';
  const answers = answerService({
    async *streamText(_task, call) {
      prompt = call.prompt;
      yield 'Yes [2.1].';
    },
    generateStructured: () => Promise.reject(new Error('not used')),
  });
  const excerpt = (text: string) => ({ text, startMs: 0, speakers: [] });
  const events = answers.answer(
    { workspaceId: 'w', meetingId: 'm', question: 'q' },
    [excerpt('first'), excerpt('long '.repeat(4000)), excerpt('last')],
    new AbortController().signal,
  );
  const [sources] = await Array.fromAsync(events);
  expect(sources).toMatchObject({
    sources: [
      { n: 1, text: 'first' },
      { n: 2, text: 'last' },
    ],
  });
  expect(prompt).toContain('[2.1] last');
  expect(prompt).not.toContain('long');
});
