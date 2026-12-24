import { randomUUID } from 'node:crypto';
import { S3Client } from '@aws-sdk/client-s3';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { createDb } from '@meetmind/db';
import { llmFromEnv } from '@meetmind/llm';
import type { Env } from '@meetmind/shared/env';
import { meetingFlow, partJob, reindexJob, STAGES } from '@meetmind/shared/queue';
import { FlowProducer, Queue } from 'bullmq';
import Fastify, { type FastifyServerOptions } from 'fastify';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from 'fastify-type-provider-zod';
import { Redis } from 'ioredis';
import { createAuth } from './auth.js';
import { errorHandler, httpError, PROBLEM_TYPE, problem } from './problem.js';
import { healthRepository } from './repositories/health.js';
import { meetingRepository } from './repositories/meetings.js';
import { qaRepository } from './repositories/qa.js';
import { searchRepository } from './repositories/search.js';
import { sharingRepository } from './repositories/sharing.js';
import { workspaceRepository } from './repositories/workspaces.js';
import { emailRepository } from './repositories/emails.js';
import { actionItemRoutes } from './routes/action-items.js';
import { adminRoutes } from './routes/admin.js';
import { askRoutes } from './routes/ask.js';
import { authRoutes } from './routes/auth.js';
import { emailRoutes } from './routes/emails.js';
import { healthRoutes } from './routes/health.js';
import { meRoutes } from './routes/me.js';
import { meetingRoutes } from './routes/meetings.js';
import { searchRoutes } from './routes/search.js';
import { sharingRoutes } from './routes/sharing.js';
import { answerService } from './services/answer.js';
import { redisCache } from './services/cache.js';
import { emailWriter } from './services/email.js';
import { mailer } from './services/mailer.js';
import { playbackService } from './services/playback.js';
import { progressFeed } from './services/progress.js';
import { queryEmbedder } from './services/query-embedding.js';
import { reranker } from './services/rerank.js';
import { uploadService } from './services/uploads.js';

export async function buildApp(env: Env, logger: FastifyServerOptions['logger'] = true) {
  const app = Fastify({
    logger,
    trustProxy: env.TRUST_PROXY,
    // Reuse the caller's request id only if it is short and harmless to log.
    genReqId: (req) => {
      const given = req.headers['x-request-id'];
      return typeof given === 'string' && /^[\w-]{1,64}$/.test(given) ? given : randomUUID();
    },
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler((request, reply) =>
    reply
      .code(404)
      .type(PROBLEM_TYPE)
      .send(JSON.stringify(problem(request, 404))),
  );
  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });

  const db = createDb(env.DATABASE_URL);
  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1 });
  const s3 = new S3Client({
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION,
    forcePathStyle: true,
    // Otherwise presigned PUT URLs demand a checksum of a body the API never sees.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY },
  });
  // Without these listeners a dropped connection is an unhandled 'error' event.
  db.$client.on('error', (err) => app.log.warn({ err }, 'database connection error'));
  redis.on('error', (err) => app.log.warn({ err }, 'redis connection error'));
  const flows = new FlowProducer({ connection: redis });
  const queues = STAGES.map((stage) => new Queue(stage, { connection: redis }));
  const queueError = (err: Error) => app.log.warn({ err }, 'queue error');
  flows.on('error', queueError);
  for (const queue of queues) queue.on('error', queueError);
  app.addHook('onClose', async () => {
    await Promise.all([flows, ...queues].map((q) => q.close()));
    redis.disconnect();
    s3.destroy();
    await db.$client.end();
  });

  // CSRF: the session cookie is SameSite=Lax, and these methods always get a CORS preflight. This
  // check refuses the rest outright: a browser tells the truth about where a request came from.
  app.addHook('onRequest', async (request) => {
    const { origin } = request.headers;
    if (['GET', 'HEAD', 'OPTIONS'].includes(request.method) || !origin) return;
    if (origin !== env.WEB_ORIGIN) throw httpError(403, 'Requests must come from the web app');
  });

  await app.register(helmet);
  await app.register(cors, { origin: env.WEB_ORIGIN, credentials: true });
  await app.register(swagger, {
    openapi: { info: { title: 'MeetMind API', version: '0.1.0' } },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, { routePrefix: '/docs', staticCSP: true });

  // Only routes that opt in are limited; counters live in Redis so all instances share them.
  await app.register(rateLimit, { global: false, redis });

  const workspaces = workspaceRepository(db);
  const auth = createAuth(env, db, workspaces);
  await app.register(authRoutes, { auth, baseUrl: env.WEB_ORIGIN });
  await app.register(meRoutes, { auth, workspaces });
  const meetings = meetingRepository(db);
  const uploads = uploadService(
    meetings,
    s3,
    env.S3_BUCKET,
    (flow) => flows.add(flow),
    // A job a worker holds cannot be removed; it ends on its own once the meeting is gone.
    (meetingId) => Promise.all(queues.map((q) => q.remove(`${meetingId}-${q.name}`))),
  );
  const playback = playbackService(s3, env.S3_BUCKET);
  const analyzeQueue = queues.find((q) => q.name === 'analyze')!;
  const embedQueue = queues.find((q) => q.name === 'embed')!;
  const feed = progressFeed(redis, (err) => app.log.warn({ err }, 'redis subscriber error'));
  // Open event streams would otherwise keep the server from closing.
  app.addHook('preClose', async () => feed.close());
  await app.register(meetingRoutes, {
    auth,
    workspaces,
    meetings,
    uploads,
    playback,
    feed,
    regenerate: (data) => {
      const { name, data: jobData, opts } = partJob(data);
      return analyzeQueue.add(name, jobData, opts);
    },
    reindex: (data) => {
      const { name, data: jobData, opts } = reindexJob(data);
      return embedQueue.add(name, jobData, opts);
    },
    retry: async (data, stages) => {
      for (const stage of stages) {
        const job = await queues
          .find((q) => q.name === stage)!
          .getJob(`${data.meetingId}-${stage}`);
        if (!job) {
          // Redis lost it (a flush, or a restart without its data): start the meeting over.
          await flows.add(meetingFlow(data));
          return;
        }
        if (await job.isFailed()) await job.retry('failed', { resetAttemptsMade: true });
      }
    },
  });
  const cache = redisCache(redis);
  const search = searchRepository(db, queryEmbedder(env.OLLAMA_URL, cache), {
    cache,
    rerank: env.RERANK ? reranker(env.TRANSCRIBER_URL) : undefined,
    onRerankError: (err) => app.log.warn({ err }, 'results not reranked'),
  });
  const llm = llmFromEnv(env, db);
  const answers = answerService(llm);
  await app.register(searchRoutes, { auth, workspaces, search, answers });
  await app.register(askRoutes, { auth, workspaces, search, answers, qa: qaRepository(db) });

  await app.register(emailRoutes, {
    auth,
    workspaces,
    meetings,
    emails: emailRepository(db),
    write: emailWriter(llm),
    send: mailer(env.SMTP_URL, env.MAIL_FROM),
  });

  await app.register(sharingRoutes, {
    auth,
    workspaces,
    meetings,
    playback,
    sharing: sharingRepository(db),
  });

  await app.register(actionItemRoutes, { auth, workspaces, meetings });

  await app.register(adminRoutes, {
    auth,
    adminIds: env.ADMIN_USER_IDS,
    webOrigin: env.WEB_ORIGIN,
    queues,
  });

  await app.register(healthRoutes, {
    repo: healthRepository({ db, redis, s3, bucket: env.S3_BUCKET }),
  });

  return app;
}
