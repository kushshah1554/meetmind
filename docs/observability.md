# Observability

Start it with `docker compose --profile observability up -d`, then set these in `.env` and restart
`pnpm dev`:

```
WORKER_METRICS_HOST=172.17.0.1           # docker0's address (`ip addr show docker0`); not 0.0.0.0
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318
```

| What                                     | Where                                                                  |
| ---------------------------------------- | ---------------------------------------------------------------------- |
| Dashboard "MeetMind pipeline" (no login) | http://localhost:3001                                                  |
| Traces                                   | http://localhost:16686 (Jaeger)                                        |
| Metrics, alert state                     | http://localhost:9090 (Prometheus); worker's raw `/metrics` on `:9464` |

The worker's metrics are then reachable from containers on this machine but not from your network
(the default, 127.0.0.1, is not reachable from Docker). They hold counts and times with stage, model
and prompt-version labels only: no ids, text or keys.

## Finding where a slow meeting spent its time

The dashboard's "Where the time went" bars and the stage p50/p95 chart show which stage is slow in
general. For one meeting, open Jaeger and search by trace id: **the meeting id without dashes**
(`3f2b8c1e-5d4a-4e7b-9a10-6c2d8e9f0a1b` is `3f2b8c1e5d4a4e7b9a106c2d8e9f0a1b`). A meeting's UUID is
32 hex digits, which is exactly a trace id, so every stage, retry, transcription chunk, diarization
and LLM call of that meeting is one trace and nothing has to be carried through the queue.

The Python service logs `trace=<id>` with the duration of each request, and the worker sends it a
`traceparent` header, so a slow chunk there can be matched to its span.

## Metrics

| Metric                                                     | Meaning                                |
| ---------------------------------------------------------- | -------------------------------------- |
| `meetmind_job_seconds{stage,outcome}`                      | duration of one attempt (histogram)    |
| `meetmind_job_failures_total{stage,final}`                 | failed attempts                        |
| `meetmind_queue_jobs{stage,state}`                         | queue depth, read at scrape time       |
| `meetmind_llm_call_seconds{provider,model,prompt,success}` | LLM latency (histogram)                |
| `meetmind_llm_tokens_total{provider,model,direction}`      | tokens in and out                      |
| `meetmind_transcription_rtf{provider}`                     | processing time / audio time per chunk |

The alert `JobFailureRateHigh` (`ops/prometheus/alerts.yml`) fires when more than 10% of attempts
failed in 15 minutes. Prometheus shows it; nothing sends it anywhere yet.

## Limits

- Only the worker is instrumented. The API adds no spans or request metrics.
- The Python service logs the trace id but does not export spans of its own.
- The root of each trace refers to a parent that is never exported, which Jaeger may flag.
- Queue depth is only reported while the worker runs.
