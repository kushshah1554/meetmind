import {
  askSchema,
  searchQuerySchema,
  searchResultsSchema,
  speakerListSchema,
} from '@meetmind/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Auth } from '../auth.js';
import { httpError } from '../problem.js';
import type { SearchRepository } from '../repositories/search.js';
import type { WorkspaceRepository } from '../repositories/workspaces.js';
import { perUser, requireAuth } from '../require-auth.js';
import { streamEvents } from './event-stream.js';
import type { AnswerService } from '../services/answer.js';

export const searchRoutes: FastifyPluginAsyncZod<{
  auth: Auth;
  workspaces: WorkspaceRepository;
  search: SearchRepository;
  answers: AnswerService;
}> = async (app, { auth, workspaces, search, answers }) => {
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

  app.get(
    '/search/speakers',
    {
      preHandler: requireAuth(auth, workspaces),
      schema: {
        tags: ['search'],
        summary: 'The names a search can be narrowed to with `speaker`',
        response: { 200: speakerListSchema },
      },
    },
    async (request) => ({ items: await search.people(request.workspaceId) }),
  );

  app.post(
    '/meetings/:id/ask',
    {
      preHandler: requireAuth(auth, workspaces),
      // Each question is an LLM call, which costs time or money.
      config: { rateLimit: { ...perUser, max: 10, timeWindow: '1 minute' } },
      schema: {
        tags: ['search'],
        summary: 'Server-Sent Events: an answer about one meeting, citing its transcript',
        params: z.object({ id: z.uuid() }),
        body: askSchema,
      },
    },
    async (request, reply) => {
      const ids = { workspaceId: request.workspaceId, meetingId: request.params.id };
      const { question } = request.body;
      const excerpts = await search.excerpts(ids.workspaceId, ids.meetingId, question, (err) =>
        request.log.warn({ err }, 'searching by keywords only'),
      );
      // Also the answer for another workspace's meeting: it has nothing to show here.
      if (!excerpts.length) throw httpError(404, 'This meeting has no transcript to ask about yet');

      await streamEvents(request, reply, (signal) =>
        answers.answer({ ...ids, question }, excerpts, signal),
      );
    },
  );
};
