import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { CreateBucketCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import {
  asc,
  createDb,
  eq,
  mediaFiles,
  meetings,
  processingJobs,
  speakers,
  transcriptSegments,
  workspaces,
} from '@meetmind/db';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { UnrecoverableError } from 'bullmq';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { RateLimited } from './processing.js';
import {
  type Diarizer,
  groqProvider,
  localProvider,
  type TranscriptionProvider,
} from './providers.js';
import { transcribeStage } from './transcribe.js';

const containers: StartedTestContainer[] = [];
let db: ReturnType<typeof createDb>;
let s3: S3Client;
let url: string;
let status = 200;
const asked: string[] = [];

// Stands in for both the Python service and Groq. Each chunk says the same two words.
const service = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    asked.push(req.url!);
    res.writeHead(status, { 'content-type': 'application/json', 'retry-after': '7' });
    if (req.url === '/transcribe') {
      const at = (JSON.parse(body) as { offset_ms: number }).offset_ms;
      const word = (start: number, word: string) => ({
        start_ms: at + start,
        end_ms: at + start + 400,
        word,
      });
      const words = [word(10_000, 'Hello'), word(11_000, 'there.')];
      const segment = { start_ms: at + 10_000, end_ms: at + 11_400, text: 'Hello there.' };
      res.end(JSON.stringify({ segments: [{ ...segment, avg_logprob: 0, words }] }));
    } else {
      expect(req.headers.authorization).toBe('Bearer key');
      expect(body).toContain('whisper-large-v3-turbo');
      res.end(
        JSON.stringify({
          segments: [{ start: 10, end: 11.4, text: ' Hello there.', avg_logprob: 0 }],
          words: [
            { word: 'Hello', start: 10, end: 10.4 },
            { word: 'there', start: 11, end: 11.4 },
          ],
        }),
      );
    }
  });
});

beforeAll(async () => {
  const [pg, store] = await Promise.all([
    new PostgreSqlContainer('pgvector/pgvector:1.0.0-pg18').start(),
    new GenericContainer('chrislusf/seaweedfs:4.58')
      .withCommand(['server', '-s3', '-dir=/data'])
      .withEnvironment({ AWS_ACCESS_KEY_ID: 'test', AWS_SECRET_ACCESS_KEY: 'test-secret' })
      .withExposedPorts(8333)
      .withWaitStrategy(Wait.forHttp('/healthz', 8333))
      .start(),
  ]);
  containers.push(pg, store);
  db = createDb(pg.getConnectionUri());
  await migrate(db, {
    migrationsFolder: new URL('../../../packages/db/migrations', import.meta.url).pathname,
  });
  s3 = new S3Client({
    endpoint: `http://${store.getHost()}:${store.getMappedPort(8333)}`,
    region: 'us-east-1',
    forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    credentials: { accessKeyId: 'test', secretAccessKey: 'test-secret' },
  });
  await s3.send(new CreateBucketCommand({ Bucket: 'test' }));
  await new Promise<void>((done) => service.listen(0, '127.0.0.1', done));
  url = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;
}, 180_000);

afterAll(async () => {
  service.close();
  s3?.destroy();
  await db?.$client.end();
  await Promise.all(containers.map((c) => c.stop().catch(() => {})));
});

beforeEach(() => {
  status = 200;
  asked.length = 0;
});

/** A meeting with two chunks, 597 s apart, and a way to run the stage on it. */
async function meeting() {
  const [workspace] = await db.insert(workspaces).values({ name: 'Test' }).returning();
  const workspaceId = workspace!.id;
  const [row] = await db.insert(meetings).values({ workspaceId, title: 't' }).returning();
  const meetingId = row!.id;
  await db
    .insert(processingJobs)
    .values({ workspaceId, meetingId, stage: 'transcribe', status: 'active' });
  // The whole recording, which diarization listens to.
  await db.insert(mediaFiles).values({
    workspaceId,
    meetingId,
    kind: 'audio',
    storageKey: `${meetingId}/audio`,
    mime: 'audio/webm',
    size: 5,
  });
  for (const [i, offsetMs] of [0, 597_000].entries()) {
    const storageKey = `${meetingId}/${i}`;
    await s3.send(new PutObjectCommand({ Bucket: 'test', Key: storageKey, Body: 'audio' }));
    await db.insert(mediaFiles).values({
      workspaceId,
      meetingId,
      kind: 'chunk',
      storageKey,
      offsetMs,
      mime: 'audio/webm',
      size: 5,
    });
  }
  const done: Record<string, unknown> = {};
  const progress: (number | null)[] = [];
  // Reads the row each time the page would be told to.
  const reads: Promise<unknown>[] = [];
  const notify = () =>
    void reads.push(
      db
        .select()
        .from(processingJobs)
        .where(eq(processingJobs.meetingId, meetingId))
        .then((rows) => progress.push(rows.find((r) => r.stage === 'transcribe')!.progress)),
    );
  const run = (provider: TranscriptionProvider, diarizer?: Diarizer) =>
    transcribeStage({ db, provider, diarizer, notify })(
      { meetingId, workspaceId },
      new AbortController().signal,
      {
        done,
        save: async (key, value) => void (done[key] = value),
      },
    );
  const saved = async () => ({
    provider: (
      await db.select().from(processingJobs).where(eq(processingJobs.meetingId, meetingId))
    )[0]!.provider,
    segments: (
      await db
        .select()
        .from(transcriptSegments)
        .where(eq(transcriptSegments.meetingId, meetingId))
        .orderBy(asc(transcriptSegments.startMs))
    ).map((s) => [s.startMs, s.endMs, s.text]),
  });
  const seen = async () => (await Promise.all(reads), progress);
  return { run, saved, done, seen, meetingId };
}

const expected = [
  [10_000, 11_400, 'Hello there.'],
  [607_000, 608_400, 'Hello there.'],
];

test('either provider saves the same segments, once, and says which it was', async () => {
  const providers = [
    localProvider(url),
    groqProvider({ apiKey: 'key', s3, bucket: 'test', baseUrl: url }),
  ];
  for (const provider of providers) {
    const { run, saved, done, seen } = await meeting();
    await run(provider);
    expect((await seen()).at(-1)).toBe(100);
    Object.keys(done).forEach((key) => delete done[key]);
    await run(provider); // a second run replaces, it does not add
    expect(await saved()).toEqual({ provider: provider.name, segments: expected });
  }
}, 60_000); // the first write to a fresh storage container is slow

test('a rate limit keeps the finished chunks for the next run', async () => {
  const provider = groqProvider({ apiKey: 'key', s3, bucket: 'test', baseUrl: url });
  const { run, saved } = await meeting();
  let calls = 0;
  const limited: TranscriptionProvider = {
    name: 'groq',
    transcribe: (part, signal) => {
      status = ++calls === 2 ? 429 : 200;
      return provider.transcribe(part, signal);
    },
  };
  const error = await run(limited).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(RateLimited);
  expect((error as RateLimited).retryAfterMs).toBe(7000);
  expect((await saved()).segments).toEqual([]);

  asked.length = 0;
  await run(limited);
  expect(asked).toHaveLength(1);
  expect((await saved()).segments).toEqual(expected);
});

test('speakers are saved and keep their names; a failure keeps the transcript', async () => {
  const provider = localProvider(url);
  const { run, saved, meetingId } = await meeting();
  const twoVoices: Diarizer = async () => [
    { startMs: 0, endMs: 100_000, speaker: 'x' },
    { startMs: 600_000, endMs: 700_000, speaker: 'y' },
  ];
  const stored = async () => {
    const rows = await db
      .select({
        label: speakers.label,
        name: speakers.displayName,
        start: transcriptSegments.startMs,
      })
      .from(transcriptSegments)
      .leftJoin(speakers, eq(speakers.id, transcriptSegments.speakerId))
      .where(eq(transcriptSegments.meetingId, meetingId))
      .orderBy(asc(transcriptSegments.startMs));
    return rows.map((r) => [r.start, r.label, r.name]);
  };
  const diarizeJob = async () => {
    const jobs = await db
      .select()
      .from(processingJobs)
      .where(eq(processingJobs.meetingId, meetingId));
    const job = jobs.find((j) => j.stage === 'diarize')!;
    return [job.status, job.error];
  };

  await run(provider, twoVoices);
  await db.update(speakers).set({ displayName: 'Priya' }).where(eq(speakers.meetingId, meetingId));
  await run(provider, twoVoices);
  expect(await stored()).toEqual([
    [10_000, 'SPEAKER_00', 'Priya'],
    [607_000, 'SPEAKER_01', 'Priya'],
  ]);
  expect(await diarizeJob()).toEqual(['completed', null]);

  await run(provider, async () => {
    throw new Error('no model');
  });
  expect((await saved()).segments).toEqual(expected);
  expect(await stored()).toEqual([
    [10_000, null, null],
    [607_000, null, null],
  ]);
  expect(await diarizeJob()).toEqual(['failed', 'no model']);
});

test('retries a service error but not a refused file', async () => {
  const { run } = await meeting();
  status = 500;
  await expect(run(localProvider(url))).rejects.not.toBeInstanceOf(UnrecoverableError);
  status = 404;
  await expect(run(localProvider(url))).rejects.toBeInstanceOf(UnrecoverableError);
});
