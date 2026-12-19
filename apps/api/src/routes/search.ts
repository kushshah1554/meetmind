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
        summary: 'Keyword search across the meetings of the current workspace',
        querystring: searchQuerySchema,
        response: { 200: searchResultsSchema },
      },
    },
    async (request) => search.keyword(request.workspaceId, request.query),
  );
};
