import { askSchema, type AskEvent, searchQuerySchema, searchResultsSchema } from '@meetmind/shared';
import type { OutgoingHttpHeaders } from 'node:http';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Auth } from '../auth.js';
import { httpError } from '../problem.js';
import type { SearchRepository } from '../repositories/search.js';
import type { WorkspaceRepository } from '../repositories/workspaces.js';
import { requireAuth } from '../require-auth.js';
import type { AnswerService } from '../services/answer.js';

// Keeps proxies from closing a quiet stream; a local model can think for minutes.
const PING_MS = 15_000;

export const searchRoutes: FastifyPluginAsyncZod<{
  auth: Auth;
  workspaces: WorkspaceRepository;
  search: SearchRepository;
  answer: AnswerService;
}> = async (app, { auth, workspaces, search, answer }) => {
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

  app.post(
    '/meetings/:id/ask',
    {
      preHandler: requireAuth(auth, workspaces),
      // Each question is an LLM call, which costs time or money.
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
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

      reply.hijack();
      const stream = reply.raw;
      if (stream.destroyed) return;
      stream.writeHead(200, {
        ...(reply.getHeaders() as OutgoingHttpHeaders),
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache, no-transform',
      });
      // A reader who leaves stops the model.
      const gone = new AbortController();
      stream.on('close', () => gone.abort());
      const send = (event: AskEvent) => void stream.write(`data: ${JSON.stringify(event)}\n\n`);
      const ping = setInterval(() => stream.write(': ping\n\n'), PING_MS);
      try {
        for await (const event of answer({ ...ids, question }, excerpts, gone.signal)) send(event);
      } catch (err) {
        if (!gone.signal.aborted) {
          request.log.warn({ err }, 'could not answer');
          // Not the error itself: it can name hosts.
          send({ type: 'error', message: 'The model could not answer. Try again.' });
        }
      } finally {
        clearInterval(ping);
        stream.end();
      }
    },
  );
};
