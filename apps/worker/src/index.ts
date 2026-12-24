import { S3Client } from '@aws-sdk/client-s3';
import { createDb } from '@meetmind/db';
import { loadEnv } from '@meetmind/shared/env';
import { PROGRESS_CHANNEL, STAGES } from '@meetmind/shared/queue';
import { Redis } from 'ioredis';
import { analyzeStage } from './analyze.js';
import { embedStage } from './embed.js';
import { llmFromEnv } from '@meetmind/llm';
import { mediaStage } from './media.js';
import { ollamaEmbedder } from '@meetmind/llm';
import { type Handler, startWorkers } from './processing.js';
import { groqProvider, localDiarizer, localProvider } from './providers.js';
import { expireAudio } from './retention.js';
import { sweepLost } from './sweep.js';
import { observeLlmCall, startTelemetry } from './telemetry.js';
import { transcribeStage } from './transcribe.js';

const env = loadEnv();
const stopTelemetry = startTelemetry({
  port: env.WORKER_METRICS_PORT,
  host: env.WORKER_METRICS_HOST,
  connection: { url: env.REDIS_URL, maxRetriesPerRequest: null },
  otlpEndpoint: env.OTEL_EXPORTER_OTLP_ENDPOINT,
});
const db = createDb(env.DATABASE_URL);
db.$client.on('error', (err) => console.error('worker: database', err.message));

const s3 = new S3Client({
  endpoint: env.S3_ENDPOINT,
  region: env.S3_REGION,
  forcePathStyle: true,
  requestChecksumCalculation: 'WHEN_REQUIRED',
  credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY },
});

// A lost message only delays what an open page shows, so it never fails a job.
const publisher = new Redis(env.REDIS_URL);
publisher.on('error', (err) => console.error('worker: redis', err.message));
const notify = (meetingId: string) =>
  void publisher
    .publish(PROGRESS_CHANNEL, meetingId)
    .catch((err) => console.error('worker: could not publish progress', err.message));

// One or the other, never a silent fallback: a failure stays visible on the job.
const provider =
  env.TRANSCRIPTION_PROVIDER === 'groq'
    ? groqProvider({ apiKey: env.GROQ_API_KEY!, s3, bucket: env.S3_BUCKET })
    : localProvider(env.TRANSCRIBER_URL);

const embed = embedStage({ db, embed: ollamaEmbedder(env.OLLAMA_URL) });
const analyze = analyzeStage({
  db,
  llm: llmFromEnv(env, db, observeLlmCall),
  embed: ollamaEmbedder(env.OLLAMA_URL),
  notify,
});
// A part that was run again is not followed by the embed stage, so it is indexed here.
// A failure is only logged: retrying the job would ask the LLM for yet another version.
const analyzeAndIndex: Handler = async (data, signal, checkpoint) => {
  await analyze(data, signal, checkpoint);
  if (!data.part) return;
  await embed(data, signal, checkpoint).catch((error) =>
    console.error(`worker: ${data.meetingId} could not be indexed: ${error.message}`),
  );
};

const workers = startWorkers({
  // BullMQ requires workers to wait for Redis rather than give up.
  connection: { url: env.REDIS_URL, maxRetriesPerRequest: null },
  db,
  handlers: {
    media: mediaStage({ db, s3, bucket: env.S3_BUCKET }),
    analyze: analyzeAndIndex,
    embed,
    transcribe: transcribeStage({
      db,
      provider,
      diarizer: env.DIARIZE ? localDiarizer(env.TRANSCRIBER_URL) : undefined,
      notify,
    }),
  },
  // Groq allows few requests a minute; its 429 answers are handled on top of this.
  notify,
  limiters: provider.name === 'groq' ? { transcribe: { max: 10, duration: 60_000 } } : {},
});
// A meeting whose jobs Redis lost would otherwise stay unfinished for good.
const sweeper = sweepLost({
  db,
  connection: { url: env.REDIS_URL, maxRetriesPerRequest: null },
  everyMs: 5 * 60_000,
});
void sweeper.start();
// Recordings past a workspace's retention are deleted; an hour is fine for a setting in days.
const expire = () =>
  expireAudio({ db, s3, bucket: env.S3_BUCKET }).catch((err) =>
    console.error('worker: could not delete expired recordings', err.message),
  );
void expire();
const expiry = setInterval(expire, 60 * 60_000);
console.log(`worker: listening on ${STAGES.join(', ')}; transcribing with ${provider.name}`);

// Longer than this and BullMQ's stalled check hands the job to another worker.
const SHUTDOWN_MS = 25_000;
let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (stopping) return; // pnpm and the terminal can both deliver the signal
    stopping = true;
    console.log(`worker: ${signal}, finishing current jobs`);
    setTimeout(() => process.exit(1), SHUTDOWN_MS).unref();
    clearInterval(expiry);
    void Promise.all([workers.close(), sweeper.close(), stopTelemetry()])
      .then(() => db.$client.end())
      .then(() => publisher.disconnect())
      .then(() => process.exit(0));
  });
}
