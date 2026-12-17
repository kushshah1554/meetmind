import { createBullBoard } from '@bull-board/api';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { FastifyAdapter } from '@bull-board/fastify';
import { fromNodeHeaders } from 'better-auth/node';
import type { Queue } from 'bullmq';
import type { FastifyPluginAsync } from 'fastify';
import type { Auth } from '../auth.js';
import { httpError } from '../problem.js';

const basePath = '/admin/queues';

/** Bull Board, for the users named in ADMIN_USER_IDS only. */
export const adminRoutes: FastifyPluginAsync<{
  auth: Auth;
  adminIds: string[];
  webOrigin: string;
  queues: Queue[];
}> = async (app, { auth, adminIds, webOrigin, queues }) => {
  // Registered in this scope, so it guards every Bull Board page, asset and action.
  app.addHook('onRequest', async (request) => {
    const session = await auth.api.getSession({ headers: fromNodeHeaders(request.headers) });
    if (!session) throw httpError(401, 'Sign in to continue');
    if (!adminIds.includes(session.user.id)) throw httpError(403, 'Admins only');
    if (request.method !== 'GET' && request.headers.origin !== webOrigin) {
      throw httpError(403, 'Cross-origin request refused');
    }
  });

  const serverAdapter = new FastifyAdapter();
  serverAdapter.setBasePath(basePath);
  createBullBoard({ queues: queues.map((q) => new BullMQAdapter(q)), serverAdapter });
  await app.register(serverAdapter.registerPlugin(), { prefix: basePath });
};
