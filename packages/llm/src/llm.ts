import { createDb, llmCalls } from '@meetmind/db';
import type { Env, LlmTask } from '@meetmind/shared/env';
import { z } from 'zod';
import {
  type Adapter,
  geminiAdapter,
  groqAdapter,
  LlmError,
  type LlmRequest,
  ollamaAdapter,
  type ProviderName,
  type Usage,
} from './llm-providers.js';

export type LlmCall = {
  workspaceId: string;
  meetingId?: string;
  /** Change it whenever the wording changes, so results can be compared. */
  promptVersion: string;
  system: string;
  prompt: string;
  temperature?: number;
  signal?: AbortSignal;
  /**
   * For background work: a rate limit that clears within a minute is waited out for as long as
   * `signal` allows, instead of counting as a failed attempt.
   */
  patient?: boolean;
};
export type CallRecord = typeof llmCalls.$inferInsert;
/** Stores one attempt and returns its id. */
export type Recorder = (call: CallRecord) => Promise<string | null>;

const ATTEMPTS = 3;
const MAX_WAIT_MS = 60_000;

/**
 * A rough count, for providers that report none and to keep prompts small enough to fit.
 * Other scripts (Nepali, Hindi) take far more tokens per character than English does.
 */
export function estimateTokens(text: string) {
  // eslint-disable-next-line no-control-regex
  const other = text.match(/[^\x00-\x7f]/g)?.length ?? 0;
  return Math.ceil((text.length - other) / 4 + other);
}

/** The answer was not JSON of the asked shape. */
export class BadOutput extends Error {}

function parse<T extends z.ZodType>(text: string, schema: T): z.infer<T> {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new BadOutput('Not valid JSON');
  }
  const result = schema.safeParse(json);
  if (!result.success) throw new BadOutput(z.prettifyError(result.error));
  return result.data;
}

export function createLlm(options: {
  adapters: Record<LlmTask, Adapter>;
  record: Recorder;
  retryDelayMs?: number;
}) {
  const { adapters, record, retryDelayMs = 2000 } = options;

  /** One call to the provider: timed, checked and recorded whatever happens. */
  async function* attempt(
    adapter: Adapter,
    call: LlmCall,
    request: LlmRequest,
    check?: (text: string) => void,
  ) {
    const input = estimateTokens(request.system + request.prompt);
    if (adapter.maxInputTokens && input > adapter.maxInputTokens) {
      throw new LlmError(`About ${input} tokens is too long for ${adapter.provider}`, false);
    }
    const timeout = AbortSignal.timeout(adapter.timeoutMs);
    const signal = call.signal ? AbortSignal.any([call.signal, timeout]) : timeout;
    const started = Date.now();
    const stream = adapter.stream(request, signal);
    let text = '';
    let usage: Usage = {};
    let success = false;
    let callId: string | null;
    try {
      let step = await stream.next();
      while (!step.done) {
        text += step.value;
        yield step.value;
        step = await stream.next();
      }
      usage = step.value;
      check?.(text);
      success = true;
    } finally {
      // Reached even if the reader of a stream walks away.
      await stream.return({});
      callId = await record({
        workspaceId: call.workspaceId,
        meetingId: call.meetingId,
        provider: adapter.provider,
        model: adapter.model,
        promptVersion: call.promptVersion,
        inputTokens: usage.inputTokens ?? input,
        outputTokens: usage.outputTokens ?? estimateTokens(text),
        latencyMs: Date.now() - started,
        success,
      }).catch((error) => {
        // An answer that was paid for is worth more than its log line.
        console.error('llm: could not record an LLM call', error.message);
        return null;
      });
    }
    return callId;
  }

  /**
   * Waits before the next attempt, or throws the error if there should be none. Returns how
   * many attempts are used up.
   */
  async function backOff(error: unknown, tries: number, { signal, patient }: LlmCall) {
    signal?.throwIfAborted();
    const known = error instanceof LlmError ? error : undefined;
    const wait = known?.retryAfterMs ?? retryDelayMs * 2 ** (tries - 1);
    // Anything else thrown here is a timeout or a broken connection.
    const free = patient && signal && known?.status === 429;
    if ((tries >= ATTEMPTS && !free) || known?.retryable === false || wait > MAX_WAIT_MS) {
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, wait));
    return free ? tries : tries + 1;
  }

  return {
    /** An answer checked against `schema`. A wrong shape gets one more try. */
    async generateStructured<T extends z.ZodType>(
      task: LlmTask,
      call: LlmCall & { schema: T },
    ): Promise<{ data: z.infer<T>; callId: string | null }> {
      const jsonSchema: Record<string, unknown> = z.toJSONSchema(call.schema);
      delete jsonSchema.$schema;
      const request: LlmRequest = {
        system: call.system,
        prompt: call.prompt,
        temperature: call.temperature ?? 0,
        jsonSchema,
      };
      let rejected = false;
      for (let tries = 1; ;) {
        let data: z.infer<T> | undefined;
        try {
          const run = attempt(adapters[task], call, request, (text) => {
            data = parse(text, call.schema);
          });
          let step = await run.next();
          while (!step.done) step = await run.next();
          return { data: data!, callId: step.value };
        } catch (error) {
          if (!(error instanceof BadOutput)) {
            tries = await backOff(error, tries, call);
            continue;
          }
          if (rejected) throw error;
          rejected = true;
          request.prompt = `${call.prompt}\n\nYour last answer was rejected:\n${error.message}\nAnswer again with JSON that fits the schema.`;
        }
      }
    },

    /** Text as it is written. Retried only while nothing has been handed out. */
    async *streamText(task: LlmTask, call: LlmCall) {
      const request = {
        system: call.system,
        prompt: call.prompt,
        temperature: call.temperature ?? 0.3,
      };
      for (let tries = 1; ;) {
        let started = false;
        try {
          for await (const delta of attempt(adapters[task], call, request)) {
            started = true;
            yield delta;
          }
          return;
        } catch (error) {
          if (started) throw error;
          tries = await backOff(error, tries, call);
        }
      }
    },
  };
}

export type Llm = ReturnType<typeof createLlm>;

const DEFAULT_MODELS: Record<ProviderName, Record<LlmTask, string>> = {
  ollama: { extract: 'qwen3:4b', summary: 'qwen3:4b' },
  groq: { extract: 'openai/gpt-oss-20b', summary: 'openai/gpt-oss-120b' },
  gemini: { extract: 'gemini-3.5-flash-lite', summary: 'gemini-3.8-flash' },
};

/** `observe` sees every call after it is recorded, for metrics. It must not throw. */
export function llmFromEnv(
  env: Env,
  db: ReturnType<typeof createDb>,
  observe?: (call: CallRecord) => void,
) {
  const adapter = (task: LlmTask) => {
    const { provider, model = DEFAULT_MODELS[provider][task] } = env.LLM[task];
    if (provider === 'groq') return groqAdapter(env.GROQ_API_KEY!, model);
    if (provider === 'gemini') return geminiAdapter(env.GEMINI_API_KEY!, model);
    return ollamaAdapter(env.OLLAMA_URL, model);
  };
  return createLlm({
    adapters: { extract: adapter('extract'), summary: adapter('summary') },
    record: async (call) => {
      observe?.(call);
      const [row] = await db.insert(llmCalls).values(call).returning({ id: llmCalls.id });
      return row!.id;
    },
  });
}
