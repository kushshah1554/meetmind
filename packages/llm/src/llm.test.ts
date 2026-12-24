import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { z } from 'zod';
import { type Adapter, geminiAdapter, groqAdapter, ollamaAdapter } from './llm-providers.js';
import { type CallRecord, createLlm } from './llm.js';

type Reply = { status?: number; body: string; retryAfter?: string };
const replies: Reply[] = [];
const asked: { url: string; body: Record<string, unknown> }[] = [];
const server = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    asked.push({ url: req.url!, body: JSON.parse(body) });
    const reply = replies.shift() ?? { status: 500, body: '' };
    res
      .writeHead(reply.status ?? 200, reply.retryAfter ? { 'retry-after': reply.retryAfter } : {})
      .end(reply.body);
  });
});
let url: string;
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => void server.close());
beforeEach(() => {
  replies.length = 0;
  asked.length = 0;
});

const json = (value: unknown): string => JSON.stringify(value);
const sse = (...chunks: unknown[]) => chunks.map((c) => `data: ${json(c)}\n\n`).join('');

/** How each provider writes an answer, whole or in two pieces. */
const providers = [
  {
    make: () => ollamaAdapter(url, 'm'),
    answer: (a: string, b = '') => ({
      body: [
        { message: { content: a } },
        { message: { content: b } },
        { done: true, prompt_eval_count: 7, eval_count: 3 },
      ]
        .map(json)
        .join('\n'),
    }),
  },
  {
    make: () => groqAdapter('k', 'm', url),
    answer: (a: string, b = '') => ({
      body: `${sse(
        { choices: [{ delta: { content: a } }] },
        { choices: [{ delta: { content: b }, finish_reason: 'stop' }] },
        { choices: [], x_groq: { usage: { prompt_tokens: 7, completion_tokens: 3 } } },
      )}data: [DONE]\n\n`,
    }),
  },
  {
    make: () => geminiAdapter('k', 'm', url),
    answer: (a: string, b = '') => ({
      body: sse(
        { candidates: [{ content: { parts: [{ text: a }] } }] },
        {
          candidates: [{ content: { parts: [{ text: b }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 3 },
        },
      ),
    }),
  },
];

function llmWith(adapter: Adapter) {
  const rows: CallRecord[] = [];
  const llm = createLlm({
    adapters: { extract: adapter, summary: adapter },
    record: async (row) => (rows.push(row), `call-${rows.length}`),
    retryDelayMs: 1,
  });
  return { llm, rows };
}

const call = { workspaceId: 'w', promptVersion: 'v1', system: 's', prompt: 'p' };
const schema = z.object({ owner: z.string() });

test('every provider gives structured and streamed answers, and logs both', async () => {
  for (const { make, answer } of providers) {
    asked.length = 0;
    const { llm, rows } = llmWith(make());
    // Groq answers a schema request in one body; the others always stream.
    replies.push(
      make().provider === 'groq'
        ? {
            body: json({
              choices: [{ message: { content: '{"owner":"Sam"}' } }],
              usage: { prompt_tokens: 7, completion_tokens: 3 },
            }),
          }
        : answer('{"owner":"Sam"}'),
    );
    expect(await llm.generateStructured('extract', { ...call, schema })).toEqual({
      data: { owner: 'Sam' },
      callId: 'call-1',
    });

    asked.length = 0;
    replies.push(answer('Sam ', 'will.'));
    let text = '';
    for await (const delta of llm.streamText('summary', call)) text += delta;
    expect(text).toBe('Sam will.');
    expect(rows).toMatchObject([
      { model: 'm', inputTokens: 7, outputTokens: 3, success: true },
      { model: 'm', inputTokens: 7, outputTokens: 3, success: true },
    ]);
  }
});

const ollama = providers[0]!;

test('a reasoning model is asked to keep its reasoning apart from plain text', async () => {
  const { llm } = llmWith(ollamaAdapter(url, 'qwen3:4b'));
  replies.push({
    body: `${json({ message: { thinking: 'Hmm', content: '' } })}\n${ollama.answer('Yes.').body}`,
  });
  let text = '';
  for await (const delta of llm.streamText('summary', call)) text += delta;
  expect([asked[0]!.body.think, text]).toEqual([true, 'Yes.']);
});

test('a wrong shape gets one more try, told what was wrong', async () => {
  const { llm, rows } = llmWith(ollama.make());
  replies.push(ollama.answer('{"owner":1}'), ollama.answer('{"owner":"Sam"}'));
  const { data } = await llm.generateStructured('extract', { ...call, schema });
  expect(data).toEqual({ owner: 'Sam' });
  expect(json(asked[1]!.body.messages)).toContain('rejected');
  expect(rows.map((r) => r.success)).toEqual([false, true]);

  replies.push(ollama.answer('no'), ollama.answer('no'), ollama.answer('{"owner":"Sam"}'));
  await expect(llm.generateStructured('extract', { ...call, schema })).rejects.toThrow('JSON');
  expect(replies).toHaveLength(1);
});

test('server errors are retried, refusals and oversized prompts are not', async () => {
  const { llm, rows } = llmWith(ollama.make());
  replies.push({ status: 503, body: '' }, ollama.answer('{"owner":"Sam"}'));
  await llm.generateStructured('extract', { ...call, schema });
  expect(rows.map((r) => r.success)).toEqual([false, true]);

  asked.length = 0;
  replies.push({ status: 401, body: '' });
  await expect(llm.generateStructured('extract', { ...call, schema })).rejects.toThrow('401');
  expect(asked).toHaveLength(1);

  const long = { ...call, schema, prompt: 'x'.repeat(40_000) };
  await expect(llm.generateStructured('extract', long)).rejects.toThrow('too long');
  expect(asked).toHaveLength(1);
});

test('background work waits out a short rate limit, however often it comes', async () => {
  const { llm } = llmWith(ollama.make());
  const limited = () =>
    replies.push(...Array(5).fill({ status: 429, body: '', retryAfter: '0.01' }));
  const patient = { ...call, schema, patient: true, signal: new AbortController().signal };
  limited();
  replies.push(ollama.answer('{"owner":"Sam"}'));
  expect((await llm.generateStructured('extract', patient)).data).toEqual({ owner: 'Sam' });

  // Someone waiting for an answer is told after three attempts.
  asked.length = replies.length = 0;
  limited();
  await expect(llm.generateStructured('extract', { ...call, schema })).rejects.toThrow('429');
  expect(asked).toHaveLength(3);

  // A daily limit is not waited out by anyone.
  asked.length = replies.length = 0;
  replies.push({ status: 429, body: '', retryAfter: '3600' });
  await expect(llm.generateStructured('extract', patient)).rejects.toThrow('429');
  expect(asked).toHaveLength(1);
});
