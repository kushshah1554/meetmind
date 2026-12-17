import { CreateBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { loadEnv } from '@meetmind/shared/env';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { z } from 'zod';
import { buildApp } from './app.js';

const containers: StartedTestContainer[] = [];
let app: Awaited<ReturnType<typeof buildApp>>;
let postgres: StartedTestContainer;

beforeAll(async () => {
  const start = async (c: { start(): Promise<StartedTestContainer> }) => {
    const started = await c.start();
    containers.push(started);
    return started;
  };
  const [pg, redis, s3] = await Promise.all([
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
  ]);
  postgres = pg;

  const env = loadEnv({
    DATABASE_URL: pg.getConnectionUri(),
    REDIS_URL: `redis://${redis.getHost()}:${redis.getMappedPort(6379)}`,
    S3_ENDPOINT: `http://${s3.getHost()}:${s3.getMappedPort(8333)}`,
    S3_BUCKET: 'test',
    S3_ACCESS_KEY_ID: 'test',
    S3_SECRET_ACCESS_KEY: 'test-secret',
    OLLAMA_URL: 'http://unused',
    SMTP_URL: 'smtp://unused',
    WEB_ORIGIN: 'http://web.test',
  });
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
