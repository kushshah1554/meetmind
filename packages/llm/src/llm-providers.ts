// Feature code goes through llm.ts, not straight to these.

import { EMBED_MODEL } from '@meetmind/shared';

export type ProviderName = 'ollama' | 'groq' | 'gemini';
export type LlmRequest = {
  system: string;
  prompt: string;
  temperature: number;
  /** Present when the answer must be JSON of this shape. */
  jsonSchema?: Record<string, unknown>;
};
/** As the provider counted them; missing if it did not say. */
export type Usage = { inputTokens?: number; outputTokens?: number };
export type Adapter = {
  provider: ProviderName;
  model: string;
  timeoutMs: number;
  /** Set where a longer prompt would be cut off without any error. */
  maxInputTokens?: number;
  /** Yields the answer as it arrives and returns the token counts. */
  stream(request: LlmRequest, signal: AbortSignal): AsyncGenerator<string, Usage, undefined>;
};

export class LlmError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly retryAfterMs?: number,
    readonly status?: number,
  ) {
    super(message);
  }
}
const cutShort = (name: string) => new LlmError(`${name} stopped before finishing`, true);

async function post(
  name: ProviderName,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal: AbortSignal,
) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal,
  });
  if (response.ok) return response;
  const detail = await response.text();
  let reason = '';
  try {
    // Only the message: other fields can quote the transcript back into our logs.
    const { error } = JSON.parse(detail) as { error: string | { message: string } };
    reason = typeof error === 'string' ? error : error.message;
  } catch {
    // not JSON, so there is nothing safe to show
  }
  console.warn(`llm: ${name} answered ${response.status} ${reason.slice(0, 200)}`);
  const seconds = Number(response.headers.get('retry-after'));
  throw new LlmError(
    `${name} answered ${response.status}`,
    [408, 429].includes(response.status) ||
      response.status >= 500 ||
      // Groq's way of saying the model wrote JSON that does not fit; another go may.
      detail.includes('json_validate_failed'),
    seconds > 0 ? seconds * 1000 : undefined,
    response.status,
  );
}

async function* lines(response: Response) {
  let buffered = '';
  for await (const piece of response.body!.pipeThrough(new TextDecoderStream())) {
    const parts = (buffered + piece).split('\n');
    buffered = parts.pop()!;
    for (const part of parts) if (part.trim()) yield part.trim();
  }
  if (buffered.trim()) yield buffered.trim();
}

/** The data of each Server-Sent Event. */
async function* events(response: Response) {
  for await (const line of lines(response)) {
    if (line.startsWith('data:') && line !== 'data: [DONE]') yield JSON.parse(line.slice(5));
  }
}

const OLLAMA_CONTEXT = 8192;

export function ollamaAdapter(url: string, model: string): Adapter {
  return {
    provider: 'ollama',
    model,
    timeoutMs: 15 * 60_000, // a small model on a CPU is slow
    maxInputTokens: OLLAMA_CONTEXT - 2000, // the rest is room for the answer
    async *stream({ system, prompt, temperature, jsonSchema }, signal) {
      const think = !jsonSchema && /qwen3|deepseek-r1/.test(model);
      // Always streamed: fetch gives up after 5 minutes without any answer.
      const response = await post(
        'ollama',
        `${url.replace(/\/$/, '')}/api/chat`,
        {},
        {
          model,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: prompt },
          ],
          stream: true,
          // qwen3 reasons even when told not to; `true` at least keeps that out of the answer.
          // A schema already stops it, and models that cannot reason refuse `true`.
          think,
          format: jsonSchema,
          // num_predict stops a small model that loops: it once wrote 3,400 tokens for 500.
          // Reasoning counts against it too: at 2,000 an answer could come out empty.
          options: { temperature, num_ctx: OLLAMA_CONTEXT, num_predict: think ? 4000 : 2000 },
        },
        signal,
      );
      for await (const line of lines(response)) {
        const chunk = JSON.parse(line);
        if (chunk.error) throw new LlmError('ollama failed while answering', true);
        if (chunk.message?.content) yield chunk.message.content as string;
        if (chunk.done) {
          return { inputTokens: chunk.prompt_eval_count, outputTokens: chunk.eval_count };
        }
      }
      throw cutShort('ollama');
    },
  };
}

export function groqAdapter(
  apiKey: string,
  model: string,
  baseUrl = 'https://api.groq.com/openai/v1',
): Adapter {
  return {
    provider: 'groq',
    model,
    timeoutMs: 2 * 60_000,
    async *stream({ system, prompt, temperature, jsonSchema }, signal) {
      const response = await post(
        'groq',
        `${baseUrl}/chat/completions`,
        { authorization: `Bearer ${apiKey}` },
        {
          model,
          temperature,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: prompt },
          ],
          // gpt-oss thinks before it answers and the thinking counts against the limit: with
          // a long transcript it ran out before the JSON ended. Low effort fixed that but got
          // "by Friday" wrong, so keep the thinking and give it room instead.
          max_completion_tokens: 3000,
          // Groq cannot stream an answer that has to follow a schema.
          stream: !jsonSchema,
          // strict needs every field required (use nullable, not optional).
          ...(jsonSchema && {
            response_format: {
              type: 'json_schema',
              json_schema: { name: 'answer', strict: true, schema: jsonSchema },
            },
          }),
        },
        signal,
      );
      const counted = (u?: { prompt_tokens: number; completion_tokens: number }): Usage => ({
        inputTokens: u?.prompt_tokens,
        outputTokens: u?.completion_tokens,
      });
      if (jsonSchema) {
        const body = (await response.json()) as {
          choices: { message: { content: string } }[];
          usage?: { prompt_tokens: number; completion_tokens: number };
        };
        yield body.choices[0]!.message.content;
        return counted(body.usage);
      }
      let usage: Usage = {};
      let finished = false;
      for await (const chunk of events(response)) {
        const choice = chunk.choices?.[0];
        if (choice?.delta?.content) yield choice.delta.content as string;
        finished ||= Boolean(choice?.finish_reason);
        const reported = chunk.usage ?? chunk.x_groq?.usage;
        if (reported) usage = counted(reported);
      }
      if (!finished) throw cutShort('groq');
      return usage;
    },
  };
}

export function geminiAdapter(
  apiKey: string,
  model: string,
  baseUrl = 'https://generativelanguage.googleapis.com/v1beta',
): Adapter {
  return {
    provider: 'gemini',
    model,
    timeoutMs: 2 * 60_000,
    async *stream({ system, prompt, temperature, jsonSchema }, signal) {
      const response = await post(
        'gemini',
        `${baseUrl}/models/${model}:streamGenerateContent?alt=sse`,
        { 'x-goog-api-key': apiKey }, // not in the URL, which gets logged
        {
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: {
            temperature, // newer models ignore it
            ...(jsonSchema && {
              responseMimeType: 'application/json',
              responseJsonSchema: jsonSchema,
            }),
          },
        },
        signal,
      );
      let usage: Usage = {};
      let finished = false;
      for await (const chunk of events(response)) {
        const candidate = chunk.candidates?.[0];
        for (const part of candidate?.content?.parts ?? []) {
          if (part.text && !part.thought) yield part.text as string;
        }
        finished ||= Boolean(candidate?.finishReason);
        const u = chunk.usageMetadata;
        if (u) {
          usage = {
            inputTokens: u.promptTokenCount,
            outputTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
          };
        }
      }
      // No finishReason also covers a blocked prompt, which has no candidates.
      if (!finished) throw cutShort('gemini');
      return usage;
    },
  };
}

export type Embedder = (texts: string[], signal: AbortSignal) => Promise<number[][]>;

/** Vectors from Ollama's embedding model, one per text. */
export function ollamaEmbedder(url: string, model = EMBED_MODEL): Embedder {
  return async (texts, signal) => {
    const response = await post(
      'ollama',
      `${url.replace(/\/$/, '')}/api/embed`,
      {},
      { model, input: texts },
      AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
    );
    const { embeddings } = (await response.json()) as { embeddings: number[][] };
    return embeddings;
  };
}
