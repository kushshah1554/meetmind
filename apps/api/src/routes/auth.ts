import { fromNodeHeaders } from 'better-auth/node';
import type { FastifyPluginAsync } from 'fastify';
import type { Auth } from '../auth.js';

const emailOf = (body: unknown) => {
  const email = (body as { email?: unknown } | null | undefined)?.email;
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
};

/** Hands every /api/auth/* request to BetterAuth, which speaks the Fetch API. */
export const authRoutes: FastifyPluginAsync<{ auth: Auth; baseUrl: string }> = async (
  app,
  { auth, baseUrl },
) => {
  // The client address can be forged when no proxy overwrites it, so also limit per account.
  const limitByEmail = app.createRateLimit({
    max: 10,
    timeWindow: '1 minute',
    keyGenerator: (request) => `email:${emailOf(request.body)}`,
  });

  app.route({
    method: ['GET', 'POST'],
    url: '/api/auth/*',
    schema: { hide: true },
    // Every POST is limited, so no spelling of the login or signup path slips past.
    config: {
      rateLimit: {
        max: 10,
        timeWindow: '1 minute',
        allowList: (request) => request.method !== 'POST',
      },
    },
    async preHandler(request, reply) {
      if (request.method !== 'POST' || !emailOf(request.body)) return;
      const limit = await limitByEmail(request);
      if (!limit.isAllowed && limit.isExceeded) {
        reply.header('retry-after', limit.ttlInSeconds);
        throw Object.assign(new Error('Too many attempts for this account, try again later'), {
          statusCode: 429,
        });
      }
    },
    async handler(request, reply) {
      const response = await auth.handler(
        new Request(new URL(request.url, baseUrl), {
          method: request.method,
          headers: fromNodeHeaders(request.headers),
          body: request.body ? JSON.stringify(request.body) : undefined,
        }),
      );
      reply.code(response.status);
      for (const [name, value] of response.headers) {
        if (name !== 'set-cookie') reply.header(name, value);
      }
      // Cookies must stay separate headers; iterating Headers would be lossy.
      const cookies = response.headers.getSetCookie();
      if (cookies.length) reply.header('set-cookie', cookies);
      return reply.send(response.body ? await response.text() : null);
    },
  });
};
