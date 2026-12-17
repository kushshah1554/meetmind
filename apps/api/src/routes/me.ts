import { meSchema } from '@meetmind/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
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
          200: meSchema,
          401: problemSchema,
        },
      },
    },
    async ({ user, workspace, workspaces }) => ({ user, workspace, workspaces }),
  );
};
