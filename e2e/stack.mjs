// Starts the app on its own ports, database, queue database and bucket, with a fake model,
// so that a run never touches your own data or needs Ollama. Stops everything when it ends.
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CreateBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { Redis } from 'ioredis';
import pg from 'pg';

const root = fileURLToPath(new URL('..', import.meta.url));
const infra = {
  admin:
    process.env.E2E_ADMIN_DATABASE_URL ?? 'postgres://meetmind:meetmind@127.0.0.1:5433/meetmind',
  redis: process.env.E2E_REDIS_URL ?? 'redis://127.0.0.1:6379',
  s3: process.env.E2E_S3_ENDPOINT ?? 'http://127.0.0.1:8333',
  smtp: process.env.E2E_SMTP_URL ?? 'smtp://127.0.0.1:1025',
};
const dbUrl = new URL(infra.admin);
dbUrl.pathname = '/meetmind_e2e';

const env = {
  ...process.env,
  DATABASE_URL: dbUrl.href,
  REDIS_URL: `${infra.redis}/1`, // another Redis database than your own queues
  S3_ENDPOINT: infra.s3,
  S3_BUCKET: 'meetmind-e2e',
  S3_ACCESS_KEY_ID: 'meetmind',
  S3_SECRET_ACCESS_KEY: 'meetmind-secret',
  OLLAMA_URL: 'http://127.0.0.1:11500',
  LLM_PROVIDER: 'ollama',
  LLM_EXTRACT: '',
  LLM_SUMMARY: '',
  TRANSCRIBER_URL: 'http://127.0.0.1:8100',
  TRANSCRIPTION_PROVIDER: 'local',
  WHISPER_MODEL: 'tiny',
  WHISPER_DEVICE: 'cpu',
  WHISPER_COMPUTE_TYPE: 'int8',
  DIARIZE: 'false',
  RERANK: 'false',
  SMTP_URL: infra.smtp,
  WEB_ORIGIN: 'http://127.0.0.1:3100',
  BETTER_AUTH_SECRET: 'e2e-secret-that-is-at-least-32-characters-long',
  API_PORT: '4100',
  API_URL: 'http://127.0.0.1:4100',
  ADMIN_USER_IDS: '',
  GITHUB_CLIENT_ID: '',
  GITHUB_CLIENT_SECRET: '',
};

const children = [];
function start(name, command, args, cwd) {
  // Not detached: Playwright stops this script by killing its process group, which must
  // then hold every service, or they outlive the run and keep its output open.
  const child = spawn(command, args, {
    cwd: `${root}${cwd}`,
    env,
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  child.on('exit', (code) => code && console.error(`${name} exited with ${code}`));
  children.push(child);
  return child;
}
function run(command, args, cwd = '') {
  execFileSync(command, args, { cwd: `${root}${cwd}`, env, stdio: 'inherit' });
}
function stop() {
  for (const child of children) child.kill('SIGTERM');
}
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    stop();
    process.exit(0);
  });
}
process.on('exit', stop);

async function ready(name, url) {
  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline) {
    if (
      await fetch(url).then(
        (r) => r.status < 500,
        () => false,
      )
    )
      return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`${name} did not start`);
}

// A fresh database every run.
const admin = new pg.Client({ connectionString: infra.admin });
await admin.connect();
await admin.query('DROP DATABASE IF EXISTS meetmind_e2e WITH (FORCE)');
await admin.query('CREATE DATABASE meetmind_e2e');
await admin.end();
const redis = new Redis(env.REDIS_URL);
await redis.flushdb();
redis.disconnect();
const s3 = new S3Client({
  endpoint: infra.s3,
  region: 'us-east-1',
  forcePathStyle: true,
  credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY },
});
await s3.send(new CreateBucketCommand({ Bucket: env.S3_BUCKET })).catch((error) => {
  if (!/BucketAlready/.test(error.name)) throw error;
});
s3.destroy();

console.log('e2e: building');
run('pnpm', ['--filter', '@meetmind/api...', '--filter', '@meetmind/worker...', 'build']);
run('pnpm', ['--filter', '@meetmind/db', 'migrate']);
// The web app learns where the API is while it is built.
run('pnpm', ['--filter', '@meetmind/web', 'build']);

start('fake-ollama', 'node', ['e2e/fake-ollama.mjs'], '');
start(
  'transcriber',
  'uv',
  ['run', 'fastapi', 'run', 'app/main.py', '--host', '127.0.0.1', '--port', '8100'],
  'services/transcriber',
);
start('api', 'node', ['dist/index.js'], 'apps/api');
start('worker', 'node', ['dist/index.js'], 'apps/worker');
await Promise.all([
  ready('fake ollama', 'http://127.0.0.1:11500/api/tags'),
  ready('transcriber', 'http://127.0.0.1:8100/healthz'),
  ready('api', 'http://127.0.0.1:4100/healthz'),
]);
start(
  'web',
  'pnpm',
  ['exec', 'next', 'start', '--hostname', '127.0.0.1', '--port', '3100'],
  'apps/web',
);
await ready('web', 'http://127.0.0.1:3100/login');
console.log('e2e: ready');
// Playwright stops this process when the tests end; its exit handler stops the rest.
await new Promise(() => {});
