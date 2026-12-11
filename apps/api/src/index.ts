import Fastify from 'fastify';
import { MEETING_STATUSES } from '@meetmind/shared';

const app = Fastify({ logger: true });

app.get('/healthz', async () => ({ status: 'ok', meetingStatuses: MEETING_STATUSES.length }));

// shortcut: PORT read directly, Day 3 replaces this with the Zod env schema.
const port = Number(process.env.PORT ?? 4000);
await app.listen({ host: '0.0.0.0', port });
