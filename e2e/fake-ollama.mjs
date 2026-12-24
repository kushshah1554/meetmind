// Stands in for Ollama, so that the run is fast, free and the same every time. It answers
// from the prompt it is given, with quotes taken from the transcript so that grounding passes.
import { createServer } from 'node:http';

const PORT = Number(process.env.FAKE_OLLAMA_PORT ?? 11500);

/** The lines of the `<transcript>` in a prompt: [time, text without the speaker]. */
function lines(prompt) {
  return [...prompt.matchAll(/^\[(\d\d:\d\d:\d\d)\] (?:[^:\n]{1,40}: )?(.+)$/gm)].map((m) => [
    m[1],
    m[2],
  ]);
}

function structured(properties, prompt) {
  const [time = '00:00:00', text = 'nothing'] = lines(prompt)[0] ?? [];
  const words = text.split(' ');
  if ('keyPoints' in properties) {
    return {
      keyPoints: [{ time, point: text }],
      topics: [{ time, topic: 'Weekly planning' }],
      quotes: [{ time, speaker: null, quote: text }],
    };
  }
  if ('tldr' in properties) {
    return {
      tldr: 'The weekly planning meeting reviewed the budget and who sends the report.',
      topics: [{ title: 'Weekly planning', time: '00:00:00' }],
      overview: 'They reviewed the budget and decided who sends the report on Friday.',
    };
  }
  if ('items' in properties) {
    return {
      items: [
        { task: 'Send the report', owner: null, dueDate: null, priority: null, time, quote: text },
      ],
    };
  }
  if ('verdicts' in properties) {
    const items = [...prompt.matchAll(/^(\d+)\. Task: /gm)];
    return { verdicts: items.map(([, n]) => ({ item: Number(n), why: 'agreed', keep: true })) };
  }
  if ('decisions' in properties) {
    return {
      decisions: [
        {
          text: 'Decide who sends the report',
          decidedBy: [],
          time,
          quote: words.slice(0, 12).join(' '),
        },
      ],
      questions: [],
    };
  }
  if ('subject' in properties) {
    return {
      subject: 'Follow-up: weekly planning meeting',
      opening: 'Hello all,\n\nThanks for joining the weekly planning meeting.',
      closing: 'Let me know if anything is missing.',
    };
  }
  if ('question' in properties) return { question: 'What did they review?' };
  throw new Error(`The fake model has no answer for ${Object.keys(properties)}`);
}

const send = (response, body) => {
  response.setHeader('content-type', 'application/json');
  response.end(body);
};

createServer((request, response) => {
  let body = '';
  request.on('data', (piece) => (body += piece));
  request.on('end', () => {
    if (request.url === '/api/embed') {
      const { input } = JSON.parse(body);
      // Every text gets the same vector: search is then decided by its words.
      const one = Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0));
      return send(response, JSON.stringify({ embeddings: [input].flat().map(() => one) }));
    }
    if (request.url !== '/api/chat') return send(response, '{}'); // /api/tags, as a health check
    const { messages, format } = JSON.parse(body);
    const say = (content, done = false) =>
      `${JSON.stringify({ message: { content }, done, ...(done && { prompt_eval_count: 1, eval_count: 1 }) })}\n`;
    // For trying how the app copes with a model that does not follow the format.
    const answer = process.env.FAKE_OLLAMA_GARBAGE
      ? 'Sure! Here is what I think: lol'
      : format
        ? JSON.stringify(structured(format.properties, messages.at(-1).content))
        : `They will review the budget ${/^\[\d+\.2\]/m.exec(messages.at(-1).content)?.[0] ?? '[1]'}.`;
    response.end(say(answer) + say('', true));
  });
}).listen(PORT, '127.0.0.1', () => console.log(`fake ollama on ${PORT}`));
