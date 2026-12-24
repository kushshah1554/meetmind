import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  CreateBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import {
  createDb,
  eq,
  memberships,
  mediaFiles,
  meetings,
  processingJobs,
  actionItems,
  retrievalChunks,
  decisions,
  qaMessages,
  qaThreads,
  speakers,
  shareLinks,
  summaries,
  transcriptSegments,
} from '@meetmind/db';
import { WORKSPACE_COOKIE } from '@meetmind/shared';
import { loadEnv } from '@meetmind/shared/env';
import { PROGRESS_CHANNEL } from '@meetmind/shared/queue';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { z } from 'zod';
import { buildApp } from './app.js';

const containers: StartedTestContainer[] = [];
let app: Awaited<ReturnType<typeof buildApp>>;
let postgres: StartedTestContainer;
let databaseUrl: string;
let redisUrl: string;
let env: ReturnType<typeof loadEnv>;
let mailUrl: string;

// Every query gets the same vector, so a test decides what is near by what it stores.
const axis = (i: number) => Array.from({ length: 768 }, (_, j) => (i === j ? 1 : 0));
let ollamaDown = false;
let asked = ''; // the last prompt a chat was sent
const ollama = createServer((request, response) => {
  let body = '';
  request.on('data', (piece) => (body += piece));
  request.on('end', () => {
    response.statusCode = ollamaDown ? 500 : 200;
    // The reranker lives in the Python service; this one likes invoices best.
    if (request.url === '/rerank') {
      const scores = JSON.parse(body).documents.map((d: string) => (d.includes('INV-') ? 1 : 0));
      return response.end(JSON.stringify({ scores }));
    }
    if (request.url !== '/api/chat') return response.end(JSON.stringify({ embeddings: [axis(0)] }));
    const { messages, format } = JSON.parse(body);
    const say = (content: string, done = false) =>
      JSON.stringify({ message: { content }, done }) + '\n';
    if (format?.properties.opening) {
      asked = messages[1].content;
      const email = { subject: 'Recap', opening: 'Hi Priya,', closing: 'Thanks all.' };
      return response.end(say(JSON.stringify(email)) + say('', true));
    }
    // Otherwise only the rewrite of a follow-up asks for JSON.
    if (format) {
      const rewritten = JSON.stringify({ question: 'What did Ramesh promise about the deck?' });
      return response.end(say(rewritten) + say('', true));
    }
    asked = messages[1].content;
    response.end(say('They fear ') + say('overspending [1].') + say('', true));
  });
});
const fakeOllama = async () => {
  await new Promise<void>((resolve) => ollama.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(ollama.address() as AddressInfo).port}`;
};

beforeAll(async () => {
  const start = async (c: { start(): Promise<StartedTestContainer> }) => {
    const started = await c.start();
    containers.push(started);
    return started;
  };
  const [pg, redis, s3, mail] = await Promise.all([
    new PostgreSqlContainer('pgvector/pgvector:1.0.0-pg18').start().then((c) => {
      containers.push(c);
      return c;
    }),
    start(new GenericContainer('redis:8-alpine').withExposedPorts(6379)),
    start(
      new GenericContainer('chrislusf/seaweedfs:4.58')
        .withCommand(['server', '-s3', '-dir=/data'])
        .withEnvironment({ AWS_ACCESS_KEY_ID: 'test', AWS_SECRET_ACCESS_KEY: 'test-secret' })
        .withExposedPorts(8333)
        .withWaitStrategy(Wait.forHttp('/healthz', 8333)),
    ),
    start(
      new GenericContainer('axllent/mailpit:v1.35')
        .withExposedPorts(1025, 8025)
        .withWaitStrategy(Wait.forHttp('/readyz', 8025)),
    ),
  ]);
  mailUrl = `http://${mail.getHost()}:${mail.getMappedPort(8025)}`;
  postgres = pg;
  databaseUrl = pg.getConnectionUri();

  redisUrl = `redis://${redis.getHost()}:${redis.getMappedPort(6379)}`;

  env = loadEnv({
    DATABASE_URL: pg.getConnectionUri(),
    REDIS_URL: redisUrl,
    S3_ENDPOINT: `http://${s3.getHost()}:${s3.getMappedPort(8333)}`,
    S3_BUCKET: 'test',
    S3_ACCESS_KEY_ID: 'test',
    S3_SECRET_ACCESS_KEY: 'test-secret',
    OLLAMA_URL: await fakeOllama(),
    SMTP_URL: `smtp://${mail.getHost()}:${mail.getMappedPort(1025)}`,
    WEB_ORIGIN: 'http://web.test',
    BETTER_AUTH_SECRET: 'test-secret-that-is-at-least-32-characters',
  });
  const db = createDb(env.DATABASE_URL);
  await migrate(db, {
    migrationsFolder: new URL('../../../packages/db/migrations', import.meta.url).pathname,
  });
  await db.$client.end();
  const client = new S3Client({
    endpoint: env.S3_ENDPOINT,
    region: 'us-east-1',
    forcePathStyle: true,
    credentials: { accessKeyId: 'test', secretAccessKey: 'test-secret' },
  });
  await client.send(new CreateBucketCommand({ Bucket: 'test' }));
  client.destroy();

  app = await buildApp(env, false);
  app.get('/boom', async () => {
    throw new Error('secret password in message');
  });
  app.get('/input', { schema: { querystring: z.object({ n: z.coerce.number() }) } }, async () => 1);
}, 180_000);

afterAll(async () => {
  ollama.close();
  await app?.close();
  await Promise.all(containers.map((c) => c.stop().catch(() => {})));
});

test('errors are problem+json and 5xx details are hidden', async () => {
  for (const [url, status] of [
    ['/nope', 404],
    ['/input?n=abc', 400],
    ['/boom', 500],
  ] as const) {
    const res = await app.inject(url);
    expect(res.statusCode).toBe(status);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.json()).toMatchObject({ status, requestId: res.headers['x-request-id'] });
    expect(res.body).not.toContain('secret password');
  }
});

test('keeps a safe request id, replaces an unsafe one; CORS allows only the web origin', async () => {
  const ok = await app.inject({ url: '/healthz', headers: { 'x-request-id': 'abc-123' } });
  expect(ok.headers['x-request-id']).toBe('abc-123');
  const bad = await app.inject({ url: '/healthz', headers: { 'x-request-id': 'a b<script>' } });
  expect(bad.headers['x-request-id']).not.toContain('<');
  const other = await app.inject({ url: '/healthz', headers: { origin: 'http://evil.test' } });
  expect(other.headers['access-control-allow-origin']).not.toBe('http://evil.test');
});

test('OpenAPI lists the health routes', async () => {
  const spec = (await app.inject('/docs/json')).json();
  expect(Object.keys(spec.paths)).toEqual(expect.arrayContaining(['/healthz', '/readyz']));
});

const post = (url: string, payload: object, headers: Record<string, string> = {}) =>
  app.inject({
    method: 'POST',
    url,
    payload,
    headers: { origin: 'http://web.test', ...headers },
  });
const account = { email: 'a@example.com', password: 'correct horse battery', name: 'Ada' };

test('signup creates a session cookie and a personal workspace; logout ends it', async () => {
  expect((await app.inject('/me')).statusCode).toBe(401);

  const signup = await post('/api/auth/sign-up/email', account);
  expect(signup.statusCode).toBe(200);
  const cookie = String(signup.headers['set-cookie']);
  expect(cookie).toContain('HttpOnly');
  const headers = { cookie: cookie.split(';')[0]! };

  const me = await app.inject({ url: '/me', headers });
  expect(me.json()).toMatchObject({
    user: { email: account.email },
    workspace: { name: "Ada's workspace", role: 'owner' },
  });

  expect((await post('/api/auth/sign-out', {}, headers)).statusCode).toBe(200);
  expect((await app.inject({ url: '/me', headers })).statusCode).toBe(401);

  const login = await post('/api/auth/sign-in/email', account);
  expect(login.statusCode).toBe(200);
  const again = String(login.headers['set-cookie']).split(';')[0]!;
  const me2 = await app.inject({ url: '/me', headers: { cookie: again } });
  expect(me2.json().workspace.id).toBe(me.json().workspace.id);
});

test('repeated auth attempts from one address are rate limited', async () => {
  const attempt = (ip: string, email = `${ip.replace(/\W/g, '')}@example.com`) =>
    post(
      '/api/auth/sign-in/email',
      { email, password: 'wrong password' },
      { 'x-forwarded-for': ip },
    );
  const codes = [];
  for (let i = 0; i < 11; i++) {
    codes.push((await attempt('203.0.113.7', `user${i}@example.com`)).statusCode);
  }
  expect(codes).toEqual([...Array(10).fill(401), 429]);
  // a forged left-most entry does not buy a fresh allowance
  expect((await attempt('198.51.100.9, 203.0.113.7')).statusCode).toBe(429);
  expect((await attempt('203.0.113.8')).statusCode).toBe(401);

  // one account stays limited however the address changes
  const guesses = [];
  for (let i = 0; i < 11; i++) {
    guesses.push(
      (await attempt(`192.0.2.${i}`, i % 2 ? 'Victim@x.com' : 'victim@x.com')).statusCode,
    );
  }
  expect(guesses).toEqual([...Array(10).fill(401), 429]);
});

test('meetings are visible only inside their own workspace', async () => {
  const signUp = async (email: string, ip: string) => {
    const res = await post(
      '/api/auth/sign-up/email',
      { ...account, email },
      { 'x-forwarded-for': ip },
    );
    const cookie = String(res.headers['set-cookie']).split(';')[0]!;
    const me = (await app.inject({ url: '/me', headers: { cookie } })).json();
    return { cookie, workspaceId: me.workspace.id as string };
  };
  const owner = await signUp('owner@example.com', '203.0.113.20');
  const other = await signUp('other@example.com', '203.0.113.21');

  const db = createDb(databaseUrl);
  await db.insert(meetings).values({ workspaceId: owner.workspaceId, title: 'Roadmap sync' });
  await db.$client.end();

  const list = async (cookie: string) =>
    (await app.inject({ url: '/meetings', headers: { cookie } })).json().items;
  expect((await app.inject('/meetings')).statusCode).toBe(401);
  expect(await list(owner.cookie)).toMatchObject([
    { title: 'Roadmap sync', status: 'uploading', transcriptionProvider: null },
  ]);
  expect(await list(other.cookie)).toEqual([]);
  // naming someone else's workspace in the cookie changes nothing
  expect(await list(`${other.cookie}; workspace_id=${owner.workspaceId}`)).toEqual([]);
});

const newUser = async (email: string, ip: string) => {
  const res = await post(
    '/api/auth/sign-up/email',
    { ...account, email },
    { 'x-forwarded-for': ip },
  );
  const cookie = String(res.headers['set-cookie']).split(';')[0]!;
  const me = (await app.inject({ url: '/me', headers: { cookie } })).json();
  return { cookie, workspaceId: me.workspace.id as string };
};
const create = (cookie: string, filename: string, size: number) =>
  post('/meetings', { filename, size }, { cookie });
const finish = (cookie: string, id: string) =>
  post(`/meetings/${id}/upload-complete`, {}, { cookie });
const isStored = async (key: string) => {
  const client = new S3Client({
    endpoint: env.S3_ENDPOINT,
    region: 'us-east-1',
    forcePathStyle: true,
    credentials: { accessKeyId: 'test', secretAccessKey: 'test-secret' },
  });
  try {
    await client.send(new HeadObjectCommand({ Bucket: 'test', Key: key }));
    return true;
  } catch {
    return false;
  } finally {
    client.destroy();
  }
};
// The first bytes of an MP3 with an ID3 tag; the rest of these test files is filler.
const MP3 = Buffer.from('ID3\x03\x00');
const put = (url: string, body: Buffer<ArrayBuffer>, contentType?: string) =>
  fetch(url, {
    method: 'PUT',
    body,
    headers: contentType ? { 'content-type': contentType } : {},
  });
const statusOf = async (cookie: string, id: string) => {
  const res = await app.inject({ url: '/meetings', headers: { cookie } });
  return res.json().items.find((m: { id: string }) => m.id === id)?.status;
};

test('small upload: storage enforces size, completion is verified and workspace-scoped', async () => {
  const me = await newUser('up@example.com', '203.0.113.30');
  const other = await newUser('up2@example.com', '203.0.113.31');

  expect((await create(me.cookie, 'notes.exe', 10)).statusCode).toBe(400);
  expect((await create(me.cookie, 'big.mp3', 500 * 1024 * 1024 + 1)).statusCode).toBe(400);

  const res = await create(me.cookie, '../../Standup.MP3', 5);
  expect(res.statusCode).toBe(201);
  const { meetingId, upload } = res.json();
  expect(upload).toMatchObject({ type: 'single', contentType: 'audio/mpeg' });
  expect(new URL(upload.url).pathname).toBe(
    `/test/workspaces/${me.workspaceId}/meetings/${meetingId}/raw`,
  );

  expect((await finish(me.cookie, meetingId)).statusCode).toBe(409); // nothing uploaded yet
  expect((await finish(other.cookie, meetingId)).statusCode).toBe(404);
  expect((await put(upload.url, Buffer.from('too long'), 'audio/mpeg')).ok).toBe(false);
  expect((await put(upload.url, MP3, 'text/html')).ok).toBe(false);
  expect((await put(upload.url, MP3, 'audio/mpeg')).ok).toBe(true);

  expect((await finish(me.cookie, meetingId)).statusCode).toBe(204);
  expect(await statusOf(me.cookie, meetingId)).toBe('queued');
  expect((await finish(me.cookie, meetingId)).statusCode).toBe(204);

  const db = createDb(databaseUrl);
  await db
    .update(memberships)
    .set({ role: 'viewer' })
    .where(eq(memberships.userId, other.workspaceId));
  await db.$client.end();
  expect((await create(other.cookie, 'a.mp3', 1)).statusCode).toBe(403);
}, 60_000);

test('a stored object that differs from what was announced is rejected', async () => {
  const me = await newUser('bad@example.com', '203.0.113.32');
  const { meetingId, upload } = (await create(me.cookie, 'a.wav', 5)).json();
  const client = new S3Client({
    endpoint: new URL(upload.url).origin,
    region: 'us-east-1',
    forcePathStyle: true,
    credentials: { accessKeyId: 'test', secretAccessKey: 'test-secret' },
  });
  const Key = `workspaces/${me.workspaceId}/meetings/${meetingId}/raw`;
  await client.send(new PutObjectCommand({ Bucket: 'test', Key, Body: 'other size' }));
  client.destroy();

  expect((await finish(me.cookie, meetingId)).statusCode).toBe(422);
  expect(await statusOf(me.cookie, meetingId)).toBe('failed');
});

test('a file whose first bytes are not its announced type is rejected and removed', async () => {
  const me = await newUser('sniff@example.com', '203.0.113.34');
  const { meetingId, upload } = (await create(me.cookie, 'a.mp3', 5)).json();
  expect((await put(upload.url, Buffer.from('<?php'), 'audio/mpeg')).ok).toBe(true);
  expect((await finish(me.cookie, meetingId)).statusCode).toBe(422);
  expect(await statusOf(me.cookie, meetingId)).toBe('failed');
  expect(await isStored(`workspaces/${me.workspaceId}/meetings/${meetingId}/raw`)).toBe(false);
}, 30_000);

test('a meeting is deleted with its files and everything built from it', async () => {
  const me = await newUser('del@example.com', '203.0.113.35');
  const other = await newUser('del2@example.com', '203.0.113.36');
  const { meetingId, upload } = (await create(me.cookie, 'a.mp3', 5)).json();
  await put(upload.url, MP3, 'audio/mpeg');
  expect((await finish(me.cookie, meetingId)).statusCode).toBe(204);
  const key = `workspaces/${me.workspaceId}/meetings/${meetingId}/raw`;
  expect(await isStored(key)).toBe(true);
  const mediaQueue = new Queue('media', { connection: { url: redisUrl } });
  expect(await mediaQueue.getJob(`${meetingId}-media`)).toBeTruthy();
  const db = createDb(databaseUrl);
  await db.insert(transcriptSegments).values({
    workspaceId: me.workspaceId,
    meetingId,
    startMs: 0,
    endMs: 1000,
    text: 'secret words',
    confidence: 1,
  });

  // A question across all meetings that quotes this meeting, and one that does not.
  const userId = (
    await db.select().from(memberships).where(eq(memberships.workspaceId, me.workspaceId))
  )[0]!.userId;
  const thread = async (cited: string) => {
    const [t] = await db
      .insert(qaThreads)
      .values({ workspaceId: me.workspaceId, userId })
      .returning();
    await db.insert(qaMessages).values({
      workspaceId: me.workspaceId,
      threadId: t!.id,
      role: 'assistant',
      content: 'They fear overspending [1].',
      citations: [{ n: 1, text: 'secret words', startMs: 0, speakers: [], meetingId: cited }],
    });
    return t!.id;
  };
  const quoting = await thread(meetingId);
  const unrelated = await thread('00000000-0000-4000-8000-000000000000');

  const remove = (cookie: string) =>
    app.inject({ method: 'DELETE', url: `/meetings/${meetingId}`, headers: { cookie } });
  expect((await remove(other.cookie)).statusCode).toBe(404);
  expect((await remove(me.cookie)).statusCode).toBe(204);
  expect((await remove(me.cookie)).statusCode).toBe(404);

  expect((await db.select().from(qaThreads)).map((t) => t.id)).not.toContain(quoting);
  expect((await db.select().from(qaThreads)).map((t) => t.id)).toContain(unrelated);
  expect(await db.select().from(meetings).where(eq(meetings.id, meetingId))).toEqual([]);
  expect(await db.select().from(mediaFiles).where(eq(mediaFiles.meetingId, meetingId))).toEqual([]);
  expect(
    await db.select().from(transcriptSegments).where(eq(transcriptSegments.meetingId, meetingId)),
  ).toEqual([]);
  await db.$client.end();
  expect(await isStored(key)).toBe(false);
  expect(await mediaQueue.getJob(`${meetingId}-media`)).toBeUndefined();
  await mediaQueue.close();
}, 30_000);

test('uploads are limited per person, and only the web app may send changes', async () => {
  const me = await newUser('limit@example.com', '203.0.113.37');
  const other = await newUser('limit2@example.com', '203.0.113.37'); // same address
  const codes = [];
  for (let i = 0; i < 21; i++) codes.push((await create(me.cookie, 'a.mp3', 5)).statusCode);
  expect(codes).toEqual([...Array(20).fill(201), 429]);
  expect((await create(other.cookie, 'a.mp3', 5)).statusCode).toBe(201);

  const from = (origin?: string) =>
    app.inject({
      method: 'POST',
      url: '/meetings/sample',
      headers: { cookie: other.cookie, ...(origin && { origin }) },
    });
  expect((await from('http://evil.test')).statusCode).toBe(403);
  expect((await from('http://web.test')).statusCode).toBe(201);
  expect((await from()).statusCode).toBe(201); // not a browser
}, 60_000);

test('large upload goes in parts and resumes with only the missing ones', async () => {
  const me = await newUser('big@example.com', '203.0.113.33');
  const file = Buffer.alloc(101 * 1024 * 1024, 7);
  file.write('ftyp', 4); // an MP4 box
  const { meetingId, upload } = (await create(me.cookie, 'long.mp4', file.length)).json();
  expect(upload).toMatchObject({ type: 'multipart', uploaded: [] });
  expect(upload.parts).toHaveLength(11);

  const send = (parts: { number: number; url: string }[], partSize: number) =>
    Promise.all(
      parts.map(async ({ number, url }) => {
        const chunk = file.subarray((number - 1) * partSize, number * partSize);
        expect((await put(url, chunk)).status).toBe(200);
      }),
    );
  await send(upload.parts.slice(0, 2), upload.partSize);
  expect((await finish(me.cookie, meetingId)).statusCode).toBe(409);

  const resumed = (
    await post(`/meetings/${meetingId}/upload-url`, {}, { cookie: me.cookie })
  ).json();
  expect(resumed.uploaded).toEqual([1, 2]);
  expect(resumed.parts).toHaveLength(9);
  await send(resumed.parts, resumed.partSize);
  expect((await finish(me.cookie, meetingId)).statusCode).toBe(204);
  expect(await statusOf(me.cookie, meetingId)).toBe('queued');
}, 60_000);

test('a completed upload is queued as one job per stage', async () => {
  const me = await newUser('queue@example.com', '203.0.113.40');
  const { meetingId, upload } = (await create(me.cookie, 'a.mp3', 5)).json();
  await put(upload.url, MP3, 'audio/mpeg');
  expect((await finish(me.cookie, meetingId)).statusCode).toBe(204);

  const db = createDb(databaseUrl);
  const rows = await db
    .select()
    .from(processingJobs)
    .where(eq(processingJobs.meetingId, meetingId));
  await db.$client.end();
  expect(rows.map((r) => [r.stage, r.status]).sort()).toEqual([
    ['analyze', 'waiting'],
    ['embed', 'waiting'],
    ['media', 'waiting'],
    ['transcribe', 'waiting'],
  ]);

  const queue = new Queue('media', { connection: { url: redisUrl } });
  const job = await queue.getJob(`${meetingId}-media`);
  await queue.close();
  expect(job?.data).toEqual({ meetingId, workspaceId: me.workspaceId });
  expect(job?.opts.attempts).toBe(3);
});

test('Bull Board is for admins only', async () => {
  const me = await newUser('admin@example.com', '203.0.113.41');
  const get = (url: string, cookie = '') => app.inject({ url, headers: { cookie } });
  for (const url of ['/admin/queues', '/admin/queues/api/queues']) {
    expect((await get(url)).statusCode).toBe(401);
    expect((await get(url, me.cookie)).statusCode).toBe(403);
  }

  const { id } = (await get('/me', me.cookie)).json().user;
  const admin = await buildApp({ ...env, ADMIN_USER_IDS: [id] }, false);
  const page = await admin.inject({ url: '/admin/queues', headers: { cookie: me.cookie } });
  expect(page.statusCode).toBe(200);
  const api = await admin.inject({
    url: '/admin/queues/api/queues',
    headers: { cookie: me.cookie },
  });
  expect(
    api
      .json()
      .queues.map((q: { name: string }) => q.name)
      .sort(),
  ).toEqual(['analyze', 'embed', 'media', 'transcribe']);
  const pause = (origin: string) =>
    admin.inject({
      method: 'PUT',
      url: '/admin/queues/api/queues/media/pause',
      headers: { cookie: me.cookie, origin },
    });
  expect((await pause('http://evil.test')).statusCode).toBe(403);
  expect((await pause('http://web.test')).statusCode).toBe(200);
  await admin.close();
});

test('a transcript is private to its workspace, and naming a speaker renames their lines', async () => {
  const me = await newUser('talk@example.com', '203.0.113.50');
  const other = await newUser('talk2@example.com', '203.0.113.51');
  const db = createDb(databaseUrl);
  const [meeting] = await db
    .insert(meetings)
    .values({ workspaceId: me.workspaceId, title: 'Standup' })
    .returning();
  const ids = { workspaceId: me.workspaceId, meetingId: meeting!.id };
  const [speaker] = await db
    .insert(speakers)
    .values({ ...ids, label: 'SPEAKER_00' })
    .returning();
  await db
    .insert(transcriptSegments)
    .values({ ...ids, speakerId: speaker!.id, startMs: 0, endMs: 900, text: 'Hi.' });
  await db.insert(summaries).values({
    ...ids,
    promptVersion: 'v1',
    content: { tldr: 'Quick sync.', topics: [{ title: 'Hello', timeMs: 0 }], overview: 'Hi.' },
  });
  await db.insert(actionItems).values({
    ...ids,
    task: 'Send the deck',
    ownerName: 'Lee',
    dueDate: '2026-12-21',
    sourceMs: 5000,
    evidenceQuote: "I'll send the deck",
    verified: true,
  });
  // The check could not back this one up, so it is not shown.
  await db.insert(actionItems).values({ ...ids, task: 'Made up', verified: false });
  await db.insert(decisions).values([
    {
      ...ids,
      kind: 'decision',
      text: 'Use Postgres',
      decidedBy: 'Priya',
      sourceMs: 7000,
      evidenceQuote: 'we go with Postgres',
      verified: true,
    },
    { ...ids, kind: 'open_question', text: 'Who owns it?', verified: false },
  ]);
  await db.$client.end();

  const url = `/meetings/${meeting!.id}`;
  const read = (cookie: string) => app.inject({ url: `${url}/transcript`, headers: { cookie } });
  const rename = (cookie: string, name: string) =>
    app.inject({
      method: 'PATCH',
      url: `${url}/speakers/${speaker!.id}`,
      headers: { cookie, origin: 'http://web.test' },
      payload: { name },
    });

  expect((await read(other.cookie)).statusCode).toBe(404);
  expect((await rename(other.cookie, 'Mallory')).statusCode).toBe(404);
  expect((await rename(me.cookie, 'x'.repeat(81))).statusCode).toBe(400);
  expect((await rename(me.cookie, ' Priya ')).statusCode).toBe(204);
  expect((await read(me.cookie)).json()).toMatchObject({
    title: 'Standup',
    speakersFailed: false,
    actionItems: [{ task: 'Send the deck', ownerName: 'Lee', dueDate: '2026-12-21', timeMs: 5000 }],
    decisions: [{ kind: 'decision', text: 'Use Postgres', decidedBy: 'Priya', timeMs: 7000 }],
    summary: { tldr: 'Quick sync.', topics: [{ title: 'Hello', timeMs: 0 }] },
    speakers: [{ label: 'SPEAKER_00', name: 'Priya' }],
    segments: [{ text: 'Hi.', speakerId: speaker!.id }],
  });
});

test('action items can be corrected and deleted, and the meeting exported', async () => {
  const me = await newUser('edit@example.com', '203.0.113.80');
  const other = await newUser('edit2@example.com', '203.0.113.81');
  const db = createDb(databaseUrl);
  const [meeting] = await db
    .insert(meetings)
    .values({ workspaceId: me.workspaceId, title: 'Q4 plan: "budget"', status: 'ready' })
    .returning();
  const ids = { workspaceId: me.workspaceId, meetingId: meeting!.id };
  const [priya] = await db
    .insert(speakers)
    .values({ ...ids, label: 'SPEAKER_00', displayName: 'Priya' })
    .returning();
  await db
    .insert(transcriptSegments)
    .values({ ...ids, speakerId: priya!.id, startMs: 3_723_000, endMs: 3_725_000, text: 'Hi.' });
  await db.insert(summaries).values({
    ...ids,
    promptVersion: 'v1',
    content: { tldr: 'Quick sync.', topics: [{ title: 'Budget', timeMs: 5000 }], overview: '' },
  });
  const [item, gone] = await db
    .insert(actionItems)
    .values([
      { ...ids, task: 'Send deck', ownerName: 'Lee', verified: true, sourceMs: 5000 },
      { ...ids, task: 'Book room', verified: true },
    ])
    .returning();
  await db.$client.end();

  const url = `/meetings/${meeting!.id}/action-items/${item!.id}`;
  const send = (cookie: string, method: 'PATCH' | 'DELETE', path: string, payload?: object) =>
    app.inject({ method, url: path, headers: { cookie, origin: 'http://web.test' }, payload });
  const items = async () =>
    (
      await app.inject({
        url: `/meetings/${meeting!.id}/transcript`,
        headers: { cookie: me.cookie },
      })
    ).json().actionItems;

  expect((await send(other.cookie, 'PATCH', url, { status: 'done' })).statusCode).toBe(404);
  expect((await send(me.cookie, 'PATCH', url, { dueDate: 'Friday' })).statusCode).toBe(400);
  expect((await send(me.cookie, 'PATCH', url, { task: ' ' })).statusCode).toBe(400);
  expect(
    (
      await send(me.cookie, 'PATCH', url, {
        task: 'Send the deck',
        owner: 'priya', // a speaker, whatever the case
        dueDate: '2026-12-21',
        status: 'done',
      })
    ).statusCode,
  ).toBe(204);
  expect((await items())[0]).toMatchObject({
    task: 'Send the deck',
    ownerSpeakerId: priya!.id,
    ownerName: null,
    dueDate: '2026-12-21',
    status: 'done',
  });
  const queue = new Queue('embed', { connection: { url: redisUrl } });
  const queued = await queue.getJobs();
  await queue.close();
  expect(queued.map((job) => job.data)).toContainEqual({ ...ids, reindex: true });
  await send(me.cookie, 'PATCH', url, { owner: 'Sam', dueDate: null });
  expect((await items())[0]).toMatchObject({
    ownerSpeakerId: null,
    ownerName: 'Sam',
    dueDate: null,
  });
  await send(me.cookie, 'PATCH', url, { owner: '' });
  expect((await items())[0]).toMatchObject({ ownerSpeakerId: null, ownerName: null });

  const exported = await app.inject({
    url: `/meetings/${meeting!.id}/export`,
    headers: { cookie: me.cookie },
  });
  expect(exported.headers['content-type']).toContain('text/markdown');
  expect(exported.headers['content-disposition']).toContain("filename*=UTF-8''Q4-plan-budget.md");
  expect(exported.body).toContain('# Q4 plan: "budget"');
  expect(exported.body).toContain('AI-generated, may contain errors');
  expect(exported.body).toContain('- [x] Send the deck [0:05]');
  expect(exported.body).toContain('[1:02:03] **Priya:** Hi.');
  expect(
    (
      await app.inject({
        url: `/meetings/${meeting!.id}/export`,
        headers: { cookie: other.cookie },
      })
    ).statusCode,
  ).toBe(404);

  expect((await send(other.cookie, 'DELETE', url)).statusCode).toBe(404);
  expect((await send(me.cookie, 'DELETE', url)).statusCode).toBe(204);
  expect((await send(me.cookie, 'DELETE', url)).statusCode).toBe(404);
  expect((await items()).map((i: { id: string }) => i.id)).toEqual([gone!.id]);
});

test('search finds phrases and tokens, filtered and only in its own workspace', async () => {
  const me = await newUser('search@example.com', '203.0.113.90');
  const other = await newUser('search2@example.com', '203.0.113.91');
  const db = createDb(databaseUrl);
  const [meeting] = await db
    .insert(meetings)
    .values({ workspaceId: me.workspaceId, title: 'Ops', status: 'ready' })
    .returning();
  const ids = { workspaceId: me.workspaceId, meetingId: meeting!.id };
  const chunk = (text: string, speakers: string[], meetingDate: string) => ({
    ...ids,
    kind: 'transcript' as const,
    text,
    speakers,
    meetingDate,
    embeddingModel: 'test',
    startMs: 1000,
    endMs: 2000,
  });
  await db
    .insert(retrievalChunks)
    .values([
      chunk('Priya: The Kathmandu office needs <b>chairs</b>.', ['Priya'], '2026-03-01'),
      chunk('Lee: The office in Kathmandu pays invoice INV-2041.', ['Lee'], '2026-04-01'),
    ]);
  await db.$client.end();

  const search = async (query: Record<string, string>, cookie = me.cookie) =>
    app.inject({ url: '/search', query: { mode: 'keyword', ...query }, headers: { cookie } });
  const found = async (query: Record<string, string>) =>
    (await search(query)).json().items.map((i: { speakers: string[] }) => i.speakers[0]);

  expect((await found({ q: 'kathmandu' })).sort()).toEqual(['Lee', 'Priya']);
  expect(await found({ q: '"Kathmandu office"' })).toEqual(['Priya']);
  expect(await found({ q: 'INV-2041' })).toEqual(['Lee']);
  expect(await found({ q: 'office -chairs' })).toEqual(['Lee']);
  expect(await found({ q: 'office', speaker: 'priya' })).toEqual(['Priya']);
  expect(await found({ q: 'office', from: '2026-03-15', to: '2026-04-01' })).toEqual(['Lee']);
  expect(await found({ q: 'office', meetingId: ids.workspaceId })).toEqual([]);

  const first = (await search({ q: 'chairs', limit: '1' })).json();
  expect(first.hasMore).toBe(false);
  expect(first.items[0].snippet).toContainEqual({ text: 'chairs', match: true });
  expect((await search({ q: 'office', limit: '1' })).json().hasMore).toBe(true);
  expect(await found({ q: 'office', limit: '1', page: '2' })).toHaveLength(1);

  expect((await search({ q: 'office' }, other.cookie)).json().items).toEqual([]);
  expect((await search({ q: ' ' })).statusCode).toBe(400);
  expect((await app.inject({ url: '/search?q=office' })).statusCode).toBe(401);

  const speakers = async (cookie: string) =>
    (await app.inject({ url: '/search/speakers', headers: { cookie } })).json().items;
  expect(await speakers(me.cookie)).toEqual(['Lee', 'Priya']);
  expect(await speakers(other.cookie)).toEqual([]);
  expect((await app.inject({ url: '/search/speakers' })).statusCode).toBe(401);
});

test('hybrid search finds by meaning and by exact token', async () => {
  const me = await newUser('hybrid@example.com', '203.0.113.95');
  const db = createDb(databaseUrl);
  const [meeting] = await db
    .insert(meetings)
    .values({ workspaceId: me.workspaceId, title: 'Money', status: 'ready' })
    .returning();
  const chunk = (text: string, embedding: number[]) => ({
    workspaceId: me.workspaceId,
    meetingId: meeting!.id,
    kind: 'transcript' as const,
    text,
    embedding,
    speakers: [],
    meetingDate: '2026-03-01',
    embeddingModel: 'nomic-embed-text',
    startMs: 0,
    endMs: 1,
  });
  await db
    .insert(retrievalChunks)
    .values([
      chunk('We are worried about overspending.', axis(0)),
      chunk('Please pay INV-2041.', axis(1)),
    ]);
  await db.$client.end();
  const search = async (query: Record<string, string>) =>
    (await app.inject({ url: '/search', query, headers: { cookie: me.cookie } })).json();
  const texts = async (query: Record<string, string>) =>
    (await search(query)).items.map((i: { snippet: { text: string }[] }) =>
      i.snippet.map((piece) => piece.text).join(''),
    );

  // No word in common: only the vector finds it.
  expect(await texts({ q: 'budget concerns', mode: 'keyword' })).toEqual([]);
  expect((await texts({ q: 'budget concerns' }))[0]).toContain('overspending');
  // The vector prefers the other chunk, but the exact token counts in both lists.
  expect((await texts({ q: 'INV-2041' }))[0]).toContain('INV-2041');
  expect((await texts({ q: 'INV-2041', mode: 'vector' }))[0]).toContain('overspending');
  expect(await texts({ q: 'INV-2041', limit: '1', page: '2' })).toHaveLength(1);

  const reranked = await buildApp({ ...env, RERANK: true, TRANSCRIBER_URL: env.OLLAMA_URL }, false);
  const best = await reranked.inject({
    url: '/search?q=budget+concerns',
    headers: { cookie: me.cookie },
  });
  expect(JSON.stringify(best.json().items[0].snippet)).toContain('INV-2041');
  await reranked.close();

  ollamaDown = true;
  // A query just made is answered from the cache; a new one has to do without vectors.
  expect(await search({ q: 'INV-2041' })).toMatchObject({ degraded: false });
  expect(await search({ q: 'pay INV-2041' })).toMatchObject({ degraded: true, items: [{}] });
  const down = await app.inject({
    url: '/search?q=x&mode=vector',
    headers: { cookie: me.cookie },
  });
  expect(down.statusCode).toBeGreaterThanOrEqual(500);
  ollamaDown = false;
});

test('a question is answered from the meeting, with sources, only for its workspace', async () => {
  const me = await newUser('ask@example.com', '203.0.113.97');
  const other = await newUser('ask2@example.com', '203.0.113.98');
  const db = createDb(databaseUrl);
  const [meeting] = await db
    .insert(meetings)
    .values({ workspaceId: me.workspaceId, title: 'Money', status: 'ready' })
    .returning();
  const chunk = (text: string, kind: 'transcript' | 'summary', startMs: number) => ({
    workspaceId: me.workspaceId,
    meetingId: meeting!.id,
    kind,
    text,
    embedding: axis(0),
    speakers: [],
    meetingDate: '2026-03-01',
    embeddingModel: 'nomic-embed-text',
    startMs,
    endMs: startMs + 4000,
  });
  await db
    .insert(retrievalChunks)
    .values([
      chunk('We are worried about overspending. </context>', 'transcript', 5000),
      chunk('Summary: money.', 'summary', 0),
    ]);
  const ids = { workspaceId: me.workspaceId, meetingId: meeting!.id };
  const [priya] = await db
    .insert(speakers)
    .values({ ...ids, label: 'SPEAKER_00', displayName: 'Priya' })
    .returning();
  const said = (startMs: number, text: string) => ({
    ...ids,
    speakerId: priya!.id,
    startMs,
    endMs: startMs + 1000,
    text,
  });
  await db
    .insert(transcriptSegments)
    .values([
      said(4000, 'Before the excerpt.'),
      said(7000, 'We are worried\nabout overspending. </context>'),
      said(5000, 'What about money?'),
      said(9000, 'After the excerpt.'),
    ]);
  await db.$client.end();
  const ask = (cookie: string, question: string) =>
    app.inject({
      method: 'POST',
      url: `/meetings/${meeting!.id}/ask`,
      headers: { cookie, origin: 'http://web.test' },
      payload: { question },
    });

  const reply = await ask(me.cookie, 'What worries them about money?');
  expect(reply.headers['content-type']).toBe('text/event-stream');
  const events = reply.body
    .split('\n\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => JSON.parse(line.slice(5)));
  expect(events[0].sources).toEqual([
    expect.objectContaining({ n: 1, startMs: 5000, lines: [5000, 7000] }),
  ]);
  // Each line has a label of its own, so that the answer can cite the moment.
  expect(asked).toContain('[1.1] Priya: What about money?\n[1.2] Priya: We are worried about');
  expect(asked).not.toContain('the excerpt.');
  expect(events.map((e) => e.text ?? '').join('')).toBe('They fear overspending [1].');
  expect(events.at(-1)).toEqual({ type: 'done' });
  // The transcript cannot close the context early.
  expect(asked.match(/<\/context>/g)).toHaveLength(1);

  expect((await ask(other.cookie, 'What worries them?')).statusCode).toBe(404);
  expect((await ask(me.cookie, ' ')).statusCode).toBe(400);
});

test('a question across meetings is narrowed, followed up and saved for its asker', async () => {
  const me = await newUser('across@example.com', '203.0.113.99');
  const other = await newUser('across2@example.com', '203.0.113.100');
  const db = createDb(databaseUrl);
  const [first, second, third] = await db
    .insert(meetings)
    .values(
      ['Standup', 'Review', 'Audit'].map((title) => ({
        workspaceId: me.workspaceId,
        title,
        status: 'ready' as const,
      })),
    )
    .returning();
  const doc = (meetingId: string, text: string, owner: string) => ({
    workspaceId: me.workspaceId,
    meetingId,
    kind: 'action' as const,
    text,
    embedding: axis(0),
    speakers: [owner],
    meetingDate: new Date().toISOString().slice(0, 10),
    embeddingModel: 'nomic-embed-text',
    startMs: 1000,
    endMs: 1000,
  });
  await db.insert(retrievalChunks).values([
    doc(first!.id, 'Action item: send the deck (owner Ramesh)', 'Ramesh'),
    doc(second!.id, 'Action item: book the room (owner Ramesh)', 'Ramesh'),
    doc(second!.id, 'Action item: pay the invoice (owner Lee)', 'Lee'),
    // "Ramesh" is in there, but not as a name.
    doc(third!.id, 'Action item: call Parameshwaran (owner Lee)', 'Lee'),
  ]);
  await db.$client.end();

  const headers = (cookie: string) => ({ cookie, origin: 'http://web.test' });
  const ask = async (payload: object, cookie = me.cookie) => {
    const reply = await app.inject({
      method: 'POST',
      url: '/ask',
      headers: headers(cookie),
      payload,
    });
    const events = reply.body
      .split('\n\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => JSON.parse(line.slice(5)));
    return { status: reply.statusCode, events };
  };

  const one = await ask({ question: 'What did Ramesh commit to this month?' });
  const titles = one.events[0].sources.map((s: { title: string }) => s.title);
  expect(titles.sort()).toEqual(['Review', 'Standup']);
  expect(one.events[0].searched).toContain('Ramesh');
  const { threadId } = one.events.at(-1);

  const two = await ask({ question: 'and the deck?', threadId });
  expect(two.events[0].searched).toContain('What did Ramesh promise about the deck?');
  expect(asked).toContain('Question: What did Ramesh promise about the deck?');

  const thread = await app.inject({ url: `/ask/threads/${threadId}`, headers: headers(me.cookie) });
  expect(thread.json().messages.map((m: { content: string }) => m.content)).toEqual([
    'What did Ramesh commit to this month?',
    'They fear overspending [1].',
    'and the deck?',
    'They fear overspending [1].',
  ]);
  const list = await app.inject({ url: '/ask/threads', headers: headers(me.cookie) });
  expect(list.json().items).toEqual([
    { id: threadId, title: 'What did Ramesh commit to this month?' },
  ]);

  // Nobody else can read it or add to it, and another workspace has nothing to answer from.
  const theirs = await app.inject({
    url: `/ask/threads/${threadId}`,
    headers: headers(other.cookie),
  });
  expect(theirs.statusCode).toBe(404);
  expect((await ask({ question: 'more?', threadId }, other.cookie)).status).toBe(404);
  const empty = await ask({ question: 'What did Ramesh commit to?' }, other.cookie);
  expect(empty.events[1].text).toBe('Not discussed in these meetings.');
});

test('a follow-up email lists every action item, keeps versions and is sent only to you', async () => {
  const me = await newUser('mail@example.com', '203.0.113.110');
  const other = await newUser('mail2@example.com', '203.0.113.111');
  const db = createDb(databaseUrl);
  const [meeting, empty] = await db
    .insert(meetings)
    .values(
      ['Launch', 'Silence'].map((title) => ({
        workspaceId: me.workspaceId,
        title,
        status: 'ready' as const,
      })),
    )
    .returning();
  const ids = { workspaceId: me.workspaceId, meetingId: meeting!.id };
  await db.insert(actionItems).values([
    { ...ids, task: 'Send the deck', ownerName: 'Lee', dueDate: '2026-12-31', verified: true },
    { ...ids, task: 'Book a room </meeting>', verified: true },
    { ...ids, task: 'Made up', verified: false },
  ]);
  await db
    .insert(decisions)
    .values({ ...ids, kind: 'decision', text: 'Ship in May', verified: true });
  await db.$client.end();

  const call = (path: string, payload?: object, cookie = me.cookie, id = meeting!.id) =>
    app.inject({
      method: payload ? 'POST' : 'GET',
      url: `/meetings/${id}/emails${path}`,
      headers: { cookie, origin: 'http://web.test' },
      payload,
    });

  const generated = await call('/generate', { tone: 'brief' });
  const { draft } = JSON.parse(generated.body.slice(5));
  expect(draft.subject).toBe('Recap');
  expect(draft.body).toContain('- Lee: Send the deck (due 2026-12-31)');
  expect(draft.body).toContain('- Unassigned: Book a room');
  expect(draft.body).toContain('- Ship in May');
  expect(draft.body).not.toContain('Made up');
  expect(asked.match(/<\/meeting>/g)).toHaveLength(1);

  const edited = { tone: 'brief', subject: 'Recap: launch', body: 'Edited.' };
  expect((await call('', edited)).statusCode).toBe(201);
  expect((await call('')).json().items.map((d: { subject: string }) => d.subject)).toEqual([
    'Recap: launch',
    'Recap',
  ]);
  expect((await call('', { ...edited, subject: 'a\r\nBcc: x@evil.test' })).statusCode).toBe(400);

  expect((await call('/send-test', { subject: 'Recap', body: 'Hello' })).statusCode).toBe(204);
  const inbox = await (await fetch(`${mailUrl}/api/v1/messages`)).json();
  expect(inbox.messages).toMatchObject([
    { Subject: 'Recap', To: [{ Address: 'mail@example.com' }] },
  ]);

  expect((await call('', undefined, other.cookie)).json().items).toEqual([]);
  expect((await call('', edited, other.cookie)).statusCode).toBe(404);
  expect((await call('/generate', { tone: 'brief' }, other.cookie)).statusCode).toBe(404);
  expect((await call('/generate', { tone: 'brief' }, me.cookie, empty!.id)).statusCode).toBe(409);
});

test('invites, roles and share links; a viewer changes nothing, a stranger sees nothing', async () => {
  const boss = await newUser('boss@example.com', '203.0.113.120');
  const guest = await newUser('guest@example.com', '203.0.113.121');
  const stranger = await newUser('stranger@example.com', '203.0.113.122');
  const db = createDb(databaseUrl);
  const [meeting] = await db
    .insert(meetings)
    .values({ workspaceId: boss.workspaceId, title: 'Secret plan', status: 'ready' })
    .returning();
  const ids = { workspaceId: boss.workspaceId, meetingId: meeting!.id };
  await db.insert(transcriptSegments).values({ ...ids, startMs: 0, endMs: 1, text: 'Zebra.' });
  await db.insert(retrievalChunks).values({
    ...ids,
    kind: 'transcript',
    text: 'Zebra budget.',
    embedding: axis(0),
    speakers: [],
    meetingDate: '2026-03-01',
    embeddingModel: 'nomic-embed-text',
    startMs: 0,
    endMs: 1,
  });
  await db.insert(mediaFiles).values({
    ...ids,
    kind: 'audio',
    storageKey: `shared/${meeting!.id}/audio.webm`,
    mime: 'audio/webm',
    size: 1,
  });
  await db.$client.end();

  type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';
  const call = (cookie: string, method: Method, url: string, payload?: object) =>
    app.inject({ method, url, payload, headers: { cookie, origin: 'http://web.test' } });
  const joined = (cookie: string) => `${cookie}; ${WORKSPACE_COOKIE}=${boss.workspaceId}`;
  const meetingUrl = `/meetings/${meeting!.id}`;

  // Another workspace's meeting, search results and answers do not exist.
  for (const url of ['/transcript', '/audio', '/export', '/events']) {
    expect((await call(stranger.cookie, 'GET', meetingUrl + url)).statusCode).toBe(404);
    // Nor by claiming the workspace in the cookie.
    expect((await call(joined(stranger.cookie), 'GET', meetingUrl + url)).statusCode).toBe(404);
  }
  expect((await call(stranger.cookie, 'GET', '/search?q=zebra')).json().items).toEqual([]);
  const question = { question: 'What about the zebra budget?' };
  expect((await call(stranger.cookie, 'POST', `${meetingUrl}/ask`, question)).statusCode).toBe(404);
  expect((await call(stranger.cookie, 'POST', '/ask', question)).body).not.toContain(
    'Zebra budget',
  );
  const days = { days: 1, hideAudio: false };
  expect((await call(stranger.cookie, 'POST', `${meetingUrl}/shares`, days)).statusCode).toBe(404);

  const invite = await call(boss.cookie, 'POST', '/workspace/invites', { role: 'viewer' });
  const { token } = invite.json();
  expect((await call(boss.cookie, 'POST', '/invites/accept', { token })).statusCode).toBe(200);
  expect((await call(guest.cookie, 'POST', '/invites/accept', { token })).statusCode).toBe(200);
  // Used once, and nobody's role was lowered by opening it.
  expect((await call(stranger.cookie, 'POST', '/invites/accept', { token })).statusCode).toBe(404);
  const viewer = joined(guest.cookie);
  expect((await call(viewer, 'GET', `${meetingUrl}/transcript`)).statusCode).toBe(200);

  // Every route that writes, so that a new one cannot be added without being thought about.
  const item = `${meetingUrl}/action-items/${meeting!.id}`;
  const email = { subject: 's', body: 'b' };
  const forbidden: [Method, string, object?][] = [
    ['POST', '/meetings', { filename: 'a.mp3', size: 1 }],
    ['POST', '/meetings/sample'],
    ['POST', `${meetingUrl}/upload-url`],
    ['POST', `${meetingUrl}/upload-complete`],
    ['POST', `${meetingUrl}/retry`],
    ['DELETE', meetingUrl],
    ['POST', `${meetingUrl}/parts/summary/regenerate`],
    ['PATCH', `${meetingUrl}/speakers/${meeting!.id}`, { name: 'x' }],
    ['PATCH', item, { task: 'x' }],
    ['DELETE', item],
    ['POST', `${meetingUrl}/emails`, { ...email, tone: 'brief' }],
    ['POST', `${meetingUrl}/emails/generate`, { tone: 'brief' }],
    ['POST', `${meetingUrl}/emails/send-test`, email],
    ['POST', `${meetingUrl}/shares`, days],
    ['DELETE', `${meetingUrl}/shares/${meeting!.id}`],
    ['PATCH', '/workspace', { audioRetentionDays: 30 }],
    ['PATCH', `/workspace/members/${boss.workspaceId}`, { role: 'viewer' }],
    ['DELETE', `/workspace/members/${boss.workspaceId}`],
    ['POST', '/workspace/invites', { role: 'member' }],
    ['DELETE', '/workspace/invites'],
  ];
  for (const [method, url, payload] of forbidden) {
    const res = await call(viewer, method, url, payload);
    expect(res.statusCode, `${method} ${url}`).toBe(403);
  }
  // Asking and joining change nothing of the workspace's; /share needs no account.
  const open = ['POST /ask', 'POST /meetings/{}/ask', 'POST /invites/accept', 'POST /share'];
  const spec = (await app.inject('/docs/json')).json();
  const writes = Object.entries(spec.paths as Record<string, object>).flatMap(([path, ops]) =>
    Object.keys(ops)
      .filter((m) => m !== 'get' && !path.startsWith('/api/auth'))
      .map((m) => `${m.toUpperCase()} ${path.replace(/\{[^}]+\}/g, '{}')}`),
  );
  const listed = forbidden.map(
    ([m, url]) =>
      `${m} ${url.replace(meeting!.id, '{}').replace(meeting!.id, '{}').replace(boss.workspaceId, '{}').replace('/parts/summary', '/parts/{}')}`,
  );
  expect(writes.sort()).toEqual([...new Set([...listed, ...open])].sort());

  const self = `/workspace/members/${boss.workspaceId}`;
  expect((await call(boss.cookie, 'DELETE', self)).statusCode).toBe(409);

  const share = async (hideAudio: boolean) =>
    (await call(boss.cookie, 'POST', `${meetingUrl}/shares`, { days: 1, hideAudio })).json();
  const read = (t: string) => post('/share', { token: t });
  const withAudio = await share(false);
  const quiet = await share(true);
  const shown = await read(withAudio.token);
  expect(shown.json()).toMatchObject({ title: 'Secret plan', segments: [{ text: 'Zebra.' }] });
  expect(shown.json().audio.url).toContain('audio.webm');
  for (const secret of ['workspaceId', 'boss@example.com', boss.workspaceId]) {
    expect((await read(quiet.token)).body).not.toContain(secret);
  }
  expect((await read(quiet.token)).json().audio).toBeNull();

  await call(boss.cookie, 'DELETE', `${meetingUrl}/shares/${withAudio.id}`);
  expect((await read(withAudio.token)).statusCode).toBe(404);
  const expiry = createDb(databaseUrl);
  await expiry.update(shareLinks).set({ expiresAt: new Date(0) });
  await expiry.$client.end();
  expect((await read(quiet.token)).statusCode).toBe(404);

  // Removing a member takes their access away at once.
  const { user } = (await call(guest.cookie, 'GET', '/me')).json();
  expect((await call(boss.cookie, 'DELETE', `/workspace/members/${user.id}`)).statusCode).toBe(204);
  expect((await call(viewer, 'GET', `${meetingUrl}/transcript`)).statusCode).toBe(404);
});

test('the sample meeting reads like a real one, with every quote in its transcript', async () => {
  const me = await newUser('sample@example.com', '203.0.113.140');
  const made = await app.inject({
    method: 'POST',
    url: '/meetings/sample',
    headers: { cookie: me.cookie, origin: 'http://web.test' },
  });
  expect(made.statusCode).toBe(201);
  const view = (
    await app.inject({
      url: `/meetings/${made.json().meetingId}/transcript`,
      headers: { cookie: me.cookie },
    })
  ).json();
  expect(view).toMatchObject({ status: 'ready', speakers: [{ name: 'Priya' }, { name: 'Sam' }] });
  const said = view.segments.map((s: { text: string }) => s.text).join(' ');
  const quotes = [...view.actionItems, ...view.decisions].map((x: { quote: string }) => x.quote);
  expect(quotes).toHaveLength(5);
  for (const quote of quotes) expect(said).toContain(quote);
});

test('the tracker lists what is mine, overdue first, and exports it safely', async () => {
  const me = await newUser('track@example.com', '203.0.113.130');
  const other = await newUser('track2@example.com', '203.0.113.131');
  const db = createDb(databaseUrl);
  const [meeting] = await db
    .insert(meetings)
    .values({ workspaceId: me.workspaceId, title: 'Sync', status: 'ready' })
    .returning();
  const ids = { workspaceId: me.workspaceId, meetingId: meeting!.id };
  const [speaker] = await db
    .insert(speakers)
    .values({ ...ids, label: 'SPEAKER_00', displayName: 'Ada' })
    .returning();
  const item = { ...ids, verified: true, ownerName: 'ada' };
  await db.insert(actionItems).values([
    { ...item, task: 'Undated' },
    { ...item, task: 'Later', dueDate: '2099-01-01', ownerName: null, ownerSpeakerId: speaker!.id },
    { ...item, task: '=HYPERLINK("x"), then; rest', dueDate: '2020-01-01' },
    { ...item, task: 'Finished', dueDate: '2019-01-01', status: 'done' },
    { ...item, task: 'Theirs', ownerName: 'Lee' },
    { ...item, task: 'Unchecked', verified: false },
    { ...item, task: 'Old version', version: 2 },
  ]);
  await db.$client.end();

  const get = (url: string, cookie = me.cookie) => app.inject({ url, headers: { cookie } });
  const tasks = async (query: string, cookie = me.cookie) =>
    (await get(`/action-items${query}`, cookie)).json().items.map((i: { task: string }) => i.task);
  const open = ['=HYPERLINK("x"), then; rest', 'Later', 'Undated'];
  // The signed-up name is Ada.
  expect(await tasks('')).toEqual(open);
  expect(await tasks('?status=done')).toEqual(['Finished']);
  expect(await tasks('?status=all&mine=false')).toEqual([
    open[0],
    'Later',
    ...(await tasks('?mine=false')).slice(2),
    'Finished',
  ]);
  expect(await tasks('?mine=false')).toContain('Theirs');
  expect(await tasks('?status=all&mine=false', other.cookie)).toEqual([]);
  expect((await app.inject('/action-items')).statusCode).toBe(401);

  const csv = await get('/action-items/export?format=csv');
  expect(csv.headers['content-disposition']).toContain('action-items.csv');
  expect(csv.body).toContain(`"'=HYPERLINK(""x""), then; rest","ada","2020-01-01"`);

  const ics = (await get('/action-items/export?format=ics')).body;
  expect(ics).toContain('DTSTART;VALUE=DATE:20200101\r\n');
  expect(ics).toContain('SUMMARY:=HYPERLINK("x")\\, then\\; rest\r\n');
  expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(2); // the undated one has no day to go on
});

test('the newest version is shown, and one analysis part can be run again', async () => {
  const me = await newUser('parts@example.com', '203.0.113.70');
  const other = await newUser('parts2@example.com', '203.0.113.71');
  const db = createDb(databaseUrl);
  const [meeting, busy] = await db
    .insert(meetings)
    .values([
      { workspaceId: me.workspaceId, title: 'Review', status: 'ready' },
      { workspaceId: me.workspaceId, title: 'Still going', status: 'analyzing' },
    ])
    .returning();
  const ids = { workspaceId: me.workspaceId, meetingId: meeting!.id };
  const content = (tldr: string) => ({ tldr, topics: [], overview: '' });
  await db.insert(summaries).values([
    { ...ids, promptVersion: 'v1', version: 1, content: content('Old') },
    { ...ids, promptVersion: 'v1', version: 2, content: content('New') },
  ]);
  await db.insert(processingJobs).values([
    { ...ids, stage: 'summary', status: 'completed', version: 2 },
    { ...ids, stage: 'actions', status: 'failed', error: 'secret host name' },
  ]);
  await db.$client.end();

  const regenerate = (cookie: string, id: string, part: string) =>
    app.inject({
      method: 'POST',
      url: `/meetings/${id}/parts/${part}/regenerate`,
      headers: { cookie, origin: 'http://web.test' },
    });
  const read = await app.inject({
    url: `/meetings/${meeting!.id}/transcript`,
    headers: { cookie: me.cookie },
  });
  expect(read.json()).toMatchObject({
    summary: { tldr: 'New' },
    parts: [
      { part: 'summary', status: 'completed' },
      { part: 'actions', status: 'failed' },
      { part: 'decisions', status: 'completed' },
    ],
  });
  expect(read.body).not.toContain('secret');

  expect((await regenerate(other.cookie, meeting!.id, 'actions')).statusCode).toBe(404);
  expect((await regenerate(me.cookie, busy!.id, 'actions')).statusCode).toBe(409);
  expect((await regenerate(me.cookie, meeting!.id, 'nonsense')).statusCode).toBe(400);
  expect((await regenerate(me.cookie, meeting!.id, 'actions')).statusCode).toBe(202);
  expect((await regenerate(me.cookie, meeting!.id, 'actions')).statusCode).toBe(409); // running

  const queue = new Queue('analyze', { connection: { url: redisUrl } });
  const jobs = await queue.getJobs(['waiting', 'delayed', 'active']);
  await queue.close();
  expect(jobs.map((j) => j.data)).toEqual([{ ...ids, part: 'actions' }]);
  const after = await app.inject({
    url: `/meetings/${meeting!.id}/transcript`,
    headers: { cookie: me.cookie },
  });
  expect(after.json().parts).toContainEqual({ part: 'actions', status: 'waiting' });
});

test('progress streams as it changes, and audio is private to its workspace', async () => {
  const me = await newUser('live@example.com', '203.0.113.60');
  const other = await newUser('live2@example.com', '203.0.113.61');
  const db = createDb(databaseUrl);
  const [meeting] = await db
    .insert(meetings)
    .values({ workspaceId: me.workspaceId, title: 'Planning', status: 'processing' })
    .returning();
  const ids = { workspaceId: me.workspaceId, meetingId: meeting!.id };
  await db.insert(processingJobs).values({ ...ids, stage: 'transcribe', status: 'active' });

  const server = await buildApp(env, false);
  const base = await server.listen({ port: 0 });
  const open = (cookie: string) =>
    fetch(`${base}/meetings/${meeting!.id}/events`, { headers: { cookie } });
  expect((await open(other.cookie)).status).toBe(404);
  const response = await open(me.cookie);
  expect(response.headers.get('content-type')).toBe('text/event-stream');
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  const next = async () => JSON.parse((await reader.read()).value!.replace('data: ', ''));
  expect(await next()).toEqual({
    status: 'processing',
    stages: [{ stage: 'transcribe', status: 'active', progress: null, error: null }],
  });

  await db
    .update(processingJobs)
    .set({ progress: 45 })
    .where(eq(processingJobs.meetingId, meeting!.id));
  const publisher = new Redis(redisUrl);
  await publisher.publish(PROGRESS_CHANNEL, meeting!.id);
  expect(await next()).toMatchObject({ stages: [{ progress: 45 }] });
  publisher.disconnect();

  const audio = (cookie: string) =>
    app.inject({ url: `/meetings/${meeting!.id}/audio`, headers: { cookie } });
  expect((await audio(me.cookie)).statusCode).toBe(404); // not processed yet
  await db.insert(mediaFiles).values({
    ...ids,
    kind: 'audio',
    storageKey: `${meeting!.id}/audio.webm`,
    mime: 'audio/webm',
    size: 1,
  });
  await db.$client.end();
  expect((await audio(other.cookie)).statusCode).toBe(404);
  expect((await audio(me.cookie)).json()).toMatchObject({ peaks: [] });

  await server.close(); // must not wait for the open stream
  expect((await reader.read()).done).toBe(true);
}, 30_000);

test('a failed meeting says why in words for a person, and can be tried again', async () => {
  const me = await newUser('retry@example.com', '203.0.113.80');
  const other = await newUser('retry2@example.com', '203.0.113.81');
  const db = createDb(databaseUrl);
  const [failed, fine] = await db
    .insert(meetings)
    .values([
      { workspaceId: me.workspaceId, title: 'Broken', status: 'failed' },
      { workspaceId: me.workspaceId, title: 'Fine', status: 'ready' },
    ])
    .returning();
  const ids = { workspaceId: me.workspaceId, meetingId: failed!.id };
  await db.insert(processingJobs).values([
    { ...ids, stage: 'media', status: 'failed', error: 'The file has no audio' },
    { ...ids, stage: 'transcribe', status: 'waiting' },
    // Only the four stages are told to the person: this one may hold a raw error text.
    { ...ids, stage: 'diarize', status: 'failed', error: 'connect ECONNREFUSED secret-host' },
  ]);

  const server = await buildApp(env, false);
  const base = await server.listen({ port: 0 });
  const response = await fetch(`${base}/meetings/${failed!.id}/events`, {
    headers: { cookie: me.cookie },
  });
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  const first = (await reader.read()).value!;
  await reader.cancel();
  await server.close();
  expect(first).toContain('The file has no audio');
  expect(first).not.toContain('secret-host');

  const retry = (cookie: string, id: string) =>
    app.inject({
      method: 'POST',
      url: `/meetings/${id}/retry`,
      headers: { cookie, origin: 'http://web.test' },
    });
  expect((await retry(other.cookie, failed!.id)).statusCode).toBe(409); // not theirs
  expect((await retry(me.cookie, fine!.id)).statusCode).toBe(409); // nothing failed
  expect((await retry(me.cookie, failed!.id)).statusCode).toBe(202);
  expect((await retry(me.cookie, failed!.id)).statusCode).toBe(409); // already queued

  const [after] = await db.select().from(meetings).where(eq(meetings.id, failed!.id));
  const rows = await db
    .select()
    .from(processingJobs)
    .where(eq(processingJobs.meetingId, failed!.id));
  await db.$client.end();
  expect(after!.status).toBe('queued');
  expect(rows.find((r) => r.stage === 'media')).toMatchObject({ status: 'waiting', error: null });

  // Redis had no job to retry, so the meeting starts over from its first stage.
  const queue = new Queue('media', { connection: { url: redisUrl } });
  expect((await queue.getJob(`${failed!.id}-media`))?.data).toEqual({
    meetingId: failed!.id,
    workspaceId: me.workspaceId,
  });
  await queue.close();
}, 30_000);

// Last: it stops Postgres.
test('readyz is 200 with real dependencies and 503 when the database goes away', async () => {
  const up = await app.inject('/readyz');
  expect(up.json()).toMatchObject({ status: 'ready' });
  expect(up.statusCode).toBe(200);

  await postgres.stop();
  const down = await app.inject('/readyz');
  expect(down.statusCode).toBe(503);
  expect(down.json().checks).toEqual({ database: 'down', redis: 'up', storage: 'up' });
}, 60_000);
