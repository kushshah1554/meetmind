import { createServer } from 'node:http';
import { context, type Context, SpanStatusCode, trace, type Span } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { BasicTracerProvider, BatchSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { Queue } from 'bullmq';
import type { ConnectionOptions } from 'bullmq';
import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from 'prom-client';
import { STAGES } from '@meetmind/shared/queue';

// Labels are only ever stages, providers, models and prompt versions: never an id or any text.
export const registry = new Registry();
const SLOW = [1, 5, 15, 60, 180, 600, 1800, 7200];

export const jobSeconds = new Histogram({
  name: 'meetmind_job_seconds',
  help: 'How long a stage took on one attempt. outcome is ok, error or rate_limited.',
  labelNames: ['stage', 'outcome'],
  buckets: SLOW,
  registers: [registry],
});
export const jobFailures = new Counter({
  name: 'meetmind_job_failures_total',
  help: 'Failed attempts. final is true when the job will not be tried again.',
  labelNames: ['stage', 'final'],
  registers: [registry],
});
export const llmSeconds = new Histogram({
  name: 'meetmind_llm_call_seconds',
  help: 'How long one LLM call took.',
  labelNames: ['provider', 'model', 'prompt', 'success'],
  buckets: [1, 5, 15, 30, 60, 120, 300],
  registers: [registry],
});
export const llmTokens = new Counter({
  name: 'meetmind_llm_tokens_total',
  help: 'Tokens sent to and received from LLMs.',
  labelNames: ['provider', 'model', 'direction'],
  registers: [registry],
});
export const transcriptionRtf = new Histogram({
  name: 'meetmind_transcription_rtf',
  help: 'Real-time factor of transcribing one chunk: processing time divided by audio time.',
  labelNames: ['provider'],
  buckets: [0.005, 0.01, 0.05, 0.1, 0.25, 0.5, 1, 2],
  registers: [registry],
});

const tracer = trace.getTracer('meetmind-worker');

/**
 * A meeting's UUID is 32 hex digits, which is exactly a trace id. So every job of a meeting, and
 * every retry or sweep of it, lands in one trace, with nothing to carry through the queue.
 */
const traceContext = (meetingId: string): Context =>
  trace.setSpanContext(context.active(), {
    traceId: meetingId.replaceAll('-', ''),
    spanId: '0000000000000001', // the meeting itself; never exported
    traceFlags: 1,
    isRemote: true,
  });

/** Runs `fn` as a span of the meeting's trace. Child spans started inside it nest under it. */
export function traced<T>(
  meetingId: string,
  name: string,
  attributes: Record<string, string | number>,
  fn: (span: Span) => Promise<T>,
) {
  const parent = trace.getSpan(context.active()) ? context.active() : traceContext(meetingId);
  return tracer.startActiveSpan(name, { attributes }, parent, async (span) => {
    try {
      return await fn(span);
    } catch (error) {
      span.setStatus({ code: SpanStatusCode.ERROR, message: (error as Error).message });
      throw error;
    } finally {
      span.end();
    }
  });
}

/** The W3C header for the Python service, so its log line can be matched to this trace. */
export function traceparent() {
  const span = trace.getActiveSpan()?.spanContext();
  return span ? `00-${span.traceId}-${span.spanId}-01` : undefined;
}

/** One finished LLM call, as a span of the stage that made it. */
export function observeLlmCall(call: {
  provider: string;
  model: string;
  promptVersion: string;
  inputTokens?: number | null;
  outputTokens?: number | null;
  latencyMs?: number | null;
  success?: boolean | null;
}) {
  const seconds = (call.latencyMs ?? 0) / 1000;
  const success = String(call.success ?? false);
  llmSeconds.observe(
    { provider: call.provider, model: call.model, prompt: call.promptVersion, success },
    seconds,
  );
  llmTokens.inc(
    { provider: call.provider, model: call.model, direction: 'input' },
    call.inputTokens ?? 0,
  );
  llmTokens.inc(
    { provider: call.provider, model: call.model, direction: 'output' },
    call.outputTokens ?? 0,
  );
  const end = Date.now();
  tracer
    .startSpan(`llm ${call.promptVersion}`, {
      startTime: end - (call.latencyMs ?? 0),
      attributes: {
        'llm.provider': call.provider,
        'llm.model': call.model,
        'llm.input_tokens': call.inputTokens ?? 0,
        'llm.output_tokens': call.outputTokens ?? 0,
        'llm.success': call.success ?? false,
      },
    })
    .end(end);
}

/**
 * Serves /metrics, and sends spans to OTEL_EXPORTER_OTLP_ENDPOINT if it is
 * set. Without it spans go nowhere, which costs next to nothing.
 */
export function startTelemetry(options: {
  port: number;
  host: string;
  connection: ConnectionOptions;
  otlpEndpoint?: string;
}) {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  let provider: BasicTracerProvider | undefined;
  if (options.otlpEndpoint) {
    provider = new BasicTracerProvider({
      spanProcessors: [
        new BatchSpanProcessor(
          new OTLPTraceExporter({ url: `${options.otlpEndpoint.replace(/\/$/, '')}/v1/traces` }),
        ),
      ],
    });
    trace.setGlobalTracerProvider(provider);
  }

  collectDefaultMetrics({ register: registry });
  const queues = STAGES.map((stage) => new Queue(stage, { connection: options.connection }));
  new Gauge({
    name: 'meetmind_queue_jobs',
    help: 'Jobs in each stage queue, by state.',
    labelNames: ['stage', 'state'],
    registers: [registry],
    // Asked at scrape time, so the number is never older than the scrape.
    async collect() {
      for (const queue of queues) {
        const counts = await queue.getJobCounts('waiting', 'active', 'delayed', 'failed');
        for (const [state, n] of Object.entries(counts)) this.set({ stage: queue.name, state }, n);
      }
    },
  });

  const server = createServer((req, res) => {
    if (req.url !== '/metrics') return void res.writeHead(404).end();
    registry.metrics().then(
      (body) => res.writeHead(200, { 'content-type': registry.contentType }).end(body),
      () => res.writeHead(500).end(),
    );
  });
  server.on('error', (err) => console.error('worker: metrics server', err.message));
  server.listen(options.port, options.host);

  return async () => {
    server.close();
    await Promise.all([...queues.map((q) => q.close()), provider?.shutdown()]);
  };
}
