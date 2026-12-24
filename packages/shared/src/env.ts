import { z } from 'zod';

export type LlmTask = 'extract' | 'summary';
const LLM_PROVIDERS = ['ollama', 'groq', 'gemini'] as const;

/** `groq`, or `groq:openai/gpt-oss-20b` to also name the model. */
const llmChoice = z.string().transform((value, context) => {
  const [name = '', ...model] = value.split(':');
  const provider = LLM_PROVIDERS.find((p) => p === name);
  if (!provider) {
    const message = `Start with one of ${LLM_PROVIDERS.join(', ')}`;
    context.addIssue({ code: 'custom', message });
    return z.NEVER;
  }
  return { provider, model: model.join(':') || undefined };
});

const envSchema = z
  .object({
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    REDIS_URL: z.url({ protocol: /^rediss?$/ }),
    S3_ENDPOINT: z.url({ protocol: /^https?$/ }),
    // Must be the bucket's own region on AWS; R2 and SeaweedFS accept the default.
    S3_REGION: z.string().min(1).default('us-east-1'),
    S3_BUCKET: z.string().min(1),
    S3_ACCESS_KEY_ID: z.string().min(1),
    S3_SECRET_ACCESS_KEY: z.string().min(1),
    OLLAMA_URL: z.url({ protocol: /^https?$/ }),
    TRANSCRIBER_URL: z.url({ protocol: /^http$/ }).default('http://127.0.0.1:8000'),
    // Who transcribes: the Python service, or Groq's hosted Whisper (audio leaves the machine).
    TRANSCRIPTION_PROVIDER: z.enum(['local', 'groq']).default('local'),
    GROQ_API_KEY: z.string().optional(),
    GEMINI_API_KEY: z.string().optional(),
    // Who writes summaries and extracts items; each task can be set on its own.
    LLM_PROVIDER: z.enum(LLM_PROVIDERS).default('ollama'),
    LLM_EXTRACT: z.union([z.literal(''), llmChoice]).optional(),
    LLM_SUMMARY: z.union([z.literal(''), llmChoice]).optional(),
    // Speaker labels. Off by default: it needs extra packages and a gated model (see README).
    DIARIZE: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    // Reorders search results with a model in the Python service. Off until evals earn it.
    RERANK: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    SMTP_URL: z.url({ protocol: /^smtps?$/ }),
    // A real SMTP provider only accepts a sender address it has verified.
    MAIL_FROM: z.string().default('MeetMind <no-reply@meetmind.local>'),
    WEB_ORIGIN: z.url({ protocol: /^https?$/ }).transform((url) => new URL(url).origin),
    BETTER_AUTH_SECRET: z.string().min(32),
    // GitHub login is off unless both are set.
    GITHUB_CLIENT_ID: z.string().optional(),
    GITHUB_CLIENT_SECRET: z.string().optional(),
    // Proxies (the web server, Caddy) whose X-Forwarded-For is believed when rate limiting.
    TRUST_PROXY: z.string().default('loopback'),
    // Comma-separated user ids (GET /api/me) allowed into /admin/queues. Empty means nobody.
    ADMIN_USER_IDS: z
      .string()
      .default('')
      .transform((ids) => ids.split(',').flatMap((id) => id.trim() || [])),
    API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    // The worker's Prometheus metrics. Prometheus in Docker needs the docker0 address.
    WORKER_METRICS_HOST: z.string().default('127.0.0.1'),
    WORKER_METRICS_PORT: z.coerce.number().int().min(1).max(65535).default(9464),
    // Where the worker sends traces (OTLP over HTTP). Unset: no traces are exported.
    OTEL_EXPORTER_OTLP_ENDPOINT: z.url({ protocol: /^https?$/ }).optional(),
  })
  .refine((env) => env.TRANSCRIPTION_PROVIDER !== 'groq' || env.GROQ_API_KEY, {
    path: ['GROQ_API_KEY'],
    message: 'Required when TRANSCRIPTION_PROVIDER is groq',
  })
  .transform(({ LLM_PROVIDER, LLM_EXTRACT, LLM_SUMMARY, ...env }) => {
    const fallback = { provider: LLM_PROVIDER, model: undefined };
    const LLM = { extract: LLM_EXTRACT || fallback, summary: LLM_SUMMARY || fallback };
    return { ...env, LLM };
  })
  .superRefine((env, context) => {
    const used: string[] = Object.values(env.LLM).map((choice) => choice.provider);
    for (const [provider, key] of [
      ['groq', 'GROQ_API_KEY'],
      ['gemini', 'GEMINI_API_KEY'],
    ] as const) {
      if (used.includes(provider) && !env[key]) {
        const message = `Required when an LLM task uses ${provider}`;
        context.addIssue({ code: 'custom', path: [key], message });
      }
    }
  });

export type Env = z.infer<typeof envSchema>;

/** Call once at startup; throws an error naming every missing or invalid variable. */
export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    // prettifyError lists variable names and reasons, never the values (they hold secrets).
    throw new Error(`Invalid environment (see .env.example):\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}
