import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Auth } from '../auth.js';
import { problemSchema } from '../problem.js';
import type { WorkspaceRepository } from '../repositories/workspaces.js';
import { requireAuth } from '../require-auth.js';

export const meRoutes: FastifyPluginAsyncZod<{
  auth: Auth;
  workspaces: WorkspaceRepository;
}> = async (app, { auth, workspaces }) => {
  app.get(
    '/me',
    {
      preHandler: requireAuth(auth, workspaces),
      schema: {
        tags: ['auth'],
        summary: 'The signed-in user and their workspace',
        response: {
          200: z.object({
            user: z.object({ id: z.string(), name: z.string(), email: z.string() }),
            workspace: z.object({
              id: z.string(),
              name: z.string(),
              role: z.enum(['owner', 'member', 'viewer']),
            }),
          }),
          401: problemSchema,
        },
      },
    },
    async (request) => ({ user: request.user, workspace: request.workspace }),
  );
};
