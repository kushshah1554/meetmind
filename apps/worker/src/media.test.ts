import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CreateBucketCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { asc, createDb, eq, mediaFiles, meetings, workspaces } from '@meetmind/db';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { UnrecoverableError } from 'bullmq';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { mediaStage } from './media.js';

// Needs ffmpeg and ffprobe installed, like the worker itself.
const containers: StartedTestContainer[] = [];
let db: ReturnType<typeof createDb>;
let s3: S3Client;
let workspaceId: string;
const fixtures = mkdtempSync(join(tmpdir(), 'fixtures-'));
const Bucket = 'test';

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
  const [workspace] = await db.insert(workspaces).values({ name: 'Test' }).returning();
  workspaceId = workspace!.id;
  s3 = new S3Client({
    endpoint: `http://${store.getHost()}:${store.getMappedPort(8333)}`,
    region: 'us-east-1',
    forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    credentials: { accessKeyId: 'test', secretAccessKey: 'test-secret' },
  });
  await s3.send(new CreateBucketCommand({ Bucket }));
}, 180_000);

afterAll(async () => {
  rmSync(fixtures, { recursive: true, force: true });
  s3?.destroy();
  await db?.$client.end();
  await Promise.all(containers.map((c) => c.stop().catch(() => {})));
});

const ffmpeg = (name: string, ...args: string[]) => {
  const out = join(fixtures, name);
  execFileSync('ffmpeg', ['-v', 'error', '-y', ...args, out]);
  return readFileSync(out);
};
const video = ['-f', 'lavfi', '-i', 'color=size=64x64:rate=1'];
const tone = (s: number) => ['-f', 'lavfi', '-i', `sine=duration=${s}`];

async function process_(body: Buffer) {
  const [meeting] = await db.insert(meetings).values({ workspaceId, title: 't' }).returning();
  const meetingId = meeting!.id;
  const prefix = `workspaces/${workspaceId}/meetings/${meetingId}`;
  const storageKey = `${prefix}/raw`;
  await s3.send(new PutObjectCommand({ Bucket, Key: storageKey, Body: body }));
  await db.insert(mediaFiles).values({
    workspaceId,
    meetingId,
    kind: 'raw',
    storageKey,
    mime: 'video/mp4',
    size: body.length,
  });
  const stage = mediaStage({ db, s3, bucket: Bucket });
  const go = () => stage({ meetingId, workspaceId }, new AbortController().signal);
  return { meetingId, prefix, go };
}
const tempDirs = () => readdirSync(tmpdir()).filter((n) => n.startsWith('meetmind-media-'));

test('a long video becomes mono audio, overlapping chunks, peaks and a duration', async () => {
  const before = tempDirs();
  const { meetingId, prefix, go } = await process_(
    ffmpeg('long.mp4', ...video, ...tone(660), '-shortest', '-c:v', 'mpeg4', '-c:a', 'aac'),
  );
  await go();
  await go(); // a retry replaces the rows instead of adding to them

  const [meeting] = await db.select().from(meetings).where(eq(meetings.id, meetingId));
  expect(meeting!.durationMs! / 1000).toBeCloseTo(660, 0);

  const rows = await db
    .select()
    .from(mediaFiles)
    .where(eq(mediaFiles.meetingId, meetingId))
    .orderBy(asc(mediaFiles.kind), asc(mediaFiles.offsetMs));
  expect(rows.map((r) => [r.kind, r.storageKey.slice(prefix.length + 1), r.offsetMs])).toEqual([
    ['raw', 'raw', null],
    ['audio', 'audio.webm', null],
    ['chunk', 'chunks/0.webm', 0],
    ['chunk', 'chunks/1.webm', 597_000],
  ]);

  const read = async (Key: string) =>
    Buffer.from(
      await (await s3.send(new GetObjectCommand({ Bucket, Key }))).Body!.transformToByteArray(),
    );
  const lengthOf = async (name: string) => {
    const file = join(fixtures, 'check.webm');
    writeFileSync(file, await read(`${prefix}/${name}`));
    const args = ['-v', 'error', '-show_entries', 'format=duration:stream=channels'];
    return JSON.parse(String(execFileSync('ffprobe', [...args, '-of', 'json', file])));
  };
  const last = await lengthOf('chunks/1.webm');
  expect(Number(last.format.duration)).toBeCloseTo(63, 0);
  expect(last.streams[0].channels).toBe(1);

  const waveform = JSON.parse(String(await read(`${prefix}/peaks.json`))) as number[];
  expect(waveform).toHaveLength(2000);
  expect(Math.max(...waveform)).toBeGreaterThan(0.1);
  expect(tempDirs()).toEqual(before);
}, 120_000);

test('files without usable audio are rejected for good', async () => {
  const before = tempDirs();
  const silent = ffmpeg('silent.mp4', ...video, '-t', '1', '-c:v', 'mpeg4');
  // A playlist posing as a recording would otherwise make ffmpeg read other files.
  writeFileSync(join(fixtures, 'secret.wav'), ffmpeg('s.wav', ...tone(1)));
  const playlist = Buffer.from(
    `#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nfile://${fixtures}/secret.wav\n#EXT-X-ENDLIST\n`,
  );
  for (const [body, message] of [
    [silent, 'no audio'],
    [playlist, 'Not a readable'],
    [Buffer.from('just some text'), 'Not a readable'],
  ] as const) {
    const { go } = await process_(body);
    const error = await go().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UnrecoverableError);
    expect((error as Error).message).toContain(message);
  }
  expect(tempDirs()).toEqual(before);
}, 60_000);
