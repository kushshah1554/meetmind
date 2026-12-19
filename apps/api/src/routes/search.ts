import { searchQuerySchema, searchResultsSchema } from '@meetmind/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Auth } from '../auth.js';
import type { SearchRepository } from '../repositories/search.js';
import type { WorkspaceRepository } from '../repositories/workspaces.js';
import { requireAuth } from '../require-auth.js';

export const searchRoutes: FastifyPluginAsyncZod<{
  auth: Auth;
  workspaces: WorkspaceRepository;
  search: SearchRepository;
}> = async (app, { auth, workspaces, search }) => {
  app.get(
    '/search',
    {
      preHandler: requireAuth(auth, workspaces),
      schema: {
        tags: ['search'],
        summary: 'Search the meetings of the current workspace by keywords, meaning or both',
        querystring: searchQuerySchema,
        response: { 200: searchResultsSchema },
      },
    },
    async (request) =>
      search.search(request.workspaceId, request.query, (err) =>
        request.log.warn({ err }, 'searching by keywords only'),
      ),
  );
};
