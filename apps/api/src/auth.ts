import { drizzleAdapter } from '@better-auth/drizzle-adapter';
import { accounts, sessions, users, verifications, type createDb } from '@meetmind/db';
import type { Env } from '@meetmind/shared/env';
import { betterAuth } from 'better-auth';
import type { WorkspaceRepository } from './repositories/workspaces.js';

export function createAuth(
  env: Env,
  db: ReturnType<typeof createDb>,
  workspaces: WorkspaceRepository,
) {
  const { GITHUB_CLIENT_ID: clientId, GITHUB_CLIENT_SECRET: clientSecret } = env;
  return betterAuth({
    // The browser reaches auth through the web app's /api proxy, so that is the public URL.
    baseURL: env.WEB_ORIGIN,
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: [env.WEB_ORIGIN],
    database: drizzleAdapter(db, {
      provider: 'pg',
      usePlural: true,
      schema: { users, sessions, accounts, verifications },
    }),
    advanced: { database: { generateId: 'uuid' } },
    emailAndPassword: { enabled: true },
    socialProviders: clientId && clientSecret ? { github: { clientId, clientSecret } } : {},
    rateLimit: { enabled: false }, // @fastify/rate-limit does this
    databaseHooks: {
      user: { create: { after: (user) => workspaces.ensurePersonal(user) } },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;
