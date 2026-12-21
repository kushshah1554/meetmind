import { context, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { beforeAll, expect, test } from 'vitest';
import { observeLlmCall, registry, traceparent, traced } from './telemetry.js';

const exporter = new InMemorySpanExporter();
beforeAll(() => {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  trace.setGlobalTracerProvider(
    new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] }),
  );
});

const meetingId = '3f2b8c1e-5d4a-4e7b-9a10-6c2d8e9f0a1b';

test('every job and call of a meeting is in one trace named by the meeting id', async () => {
  let header: string | undefined;
  await traced(meetingId, 'stage analyze', {}, async () => {
    header = traceparent();
    observeLlmCall({ provider: 'ollama', model: 'm', promptVersion: 'p.v1', latencyMs: 5 });
  });
  await traced(meetingId, 'stage embed', {}, async () => {});

  const spans = exporter.getFinishedSpans();
  expect(new Set(spans.map((s) => s.spanContext().traceId))).toEqual(
    new Set(['3f2b8c1e5d4a4e7b9a106c2d8e9f0a1b']),
  );
  const stage = spans.find((s) => s.name === 'stage analyze')!;
  const llm = spans.find((s) => s.name === 'llm p.v1')!;
  expect(llm.parentSpanContext?.spanId).toBe(stage.spanContext().spanId);
  expect(header).toBe(`00-3f2b8c1e5d4a4e7b9a106c2d8e9f0a1b-${stage.spanContext().spanId}-01`);
});

test('metrics carry no ids or text in their labels', async () => {
  const text = await registry.metrics();
  expect(text).toContain('meetmind_llm_call_seconds_count{provider="ollama",model="m"');
  expect(text).not.toContain(meetingId);
});
