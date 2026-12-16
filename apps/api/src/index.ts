import Fastify from 'fastify';
import { MEETING_STATUSES } from '@meetmind/shared';
import { loadEnv } from '@meetmind/shared/env';

const env = loadEnv();
const app = Fastify({ logger: true });

app.get('/healthz', async () => ({ status: 'ok', meetingStatuses: MEETING_STATUSES.length }));

await app.listen({ host: '0.0.0.0', port: env.API_PORT });
