import { askAllSchema, threadListSchema, threadSchema } from '@meetmind/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Auth } from '../auth.js';
import { httpError } from '../problem.js';
import type { QaRepository, Sources } from '../repositories/qa.js';
import type { SearchRepository } from '../repositories/search.js';
import type { WorkspaceRepository } from '../repositories/workspaces.js';
import { perUser, requireAuth } from '../require-auth.js';
import type { AnswerService, Turn } from '../services/answer.js';
import { parseFilters } from '../services/filters.js';
import { streamEvents } from './event-stream.js';

const NOTHING = 'Not discussed in these meetings.';
/** Three questions and their answers. */
const HISTORY = 6;

export const askRoutes: FastifyPluginAsyncZod<{
  auth: Auth;
  workspaces: WorkspaceRepository;
  search: SearchRepository;
  qa: QaRepository;
  answers: AnswerService;
}> = async (app, { auth, workspaces, search, qa, answers }) => {
  const preHandler = requireAuth(auth, workspaces);

  app.post(
    '/ask',
    {
      preHandler,
      config: { rateLimit: { ...perUser, max: 10, timeWindow: '1 minute' } },
      schema: {
        tags: ['search'],
        summary: 'Server-Sent Events: an answer about all meetings, citing them',
        body: askAllSchema,
      },
    },
    async (request, reply) => {
      const owner = { workspaceId: request.workspaceId, userId: request.user.id };
      const { question, threadId } = request.body;
      const askedAt = new Date();
      const past = threadId ? await qa.messages(owner, threadId) : [];
      if (!past) throw httpError(404, 'No such conversation');
      const history: Turn[] = past.slice(-HISTORY);

      await streamEvents(request, reply, async function* (signal) {
        const asked = { workspaceId: owner.workspaceId, question };
        const alone = await answers.standalone(asked, history, signal).catch((err) => {
          signal.throwIfAborted();
          request.log.warn({ err }, 'could not rewrite the follow-up');
          return question;
        });
        const filters = parseFilters(alone, await search.people(owner.workspaceId));
        const excerpts = await search.across(owner.workspaceId, alone, filters, (err) =>
          request.log.warn({ err }, 'searching by keywords only'),
        );
        // Shown to the person, so that a filter read wrongly can be seen.
        const searched = [
          alone === question ? '' : alone,
          filters.from ? `${filters.from} to ${filters.to}` : '',
          filters.people.join(', '),
        ]
          .filter(Boolean)
          .join(' · ');

        let answer = '';
        let sources: Sources = [];
        const events = excerpts.length
          ? answers.answer({ ...asked, question: alone }, excerpts, signal, searched)
          : [
              { type: 'sources' as const, sources, searched },
              { type: 'delta' as const, text: NOTHING },
              { type: 'done' as const },
            ];
        for await (const event of events) {
          if (event.type === 'sources') sources = event.sources;
          if (event.type === 'delta') answer += event.text;
          if (event.type !== 'done') {
            yield event;
            continue;
          }
          // Only a finished answer is kept.
          const saved = await qa.save(owner, { threadId, question, askedAt, answer, sources });
          yield { type: 'done', threadId: saved };
        }
      });
    },
  );

  app.get(
    '/ask/threads',
    {
      preHandler,
      schema: {
        tags: ['search'],
        summary: 'Your recent conversations in this workspace',
        response: { 200: threadListSchema },
      },
    },
    async (request) => ({
      items: await qa.list({ workspaceId: request.workspaceId, userId: request.user.id }),
    }),
  );

  app.get(
    '/ask/threads/:id',
    {
      preHandler,
      schema: {
        tags: ['search'],
        summary: 'One conversation with its sources',
        params: z.object({ id: z.uuid() }),
        response: { 200: threadSchema },
      },
    },
    async (request) => {
      const owner = { workspaceId: request.workspaceId, userId: request.user.id };
      const found = await qa.messages(owner, request.params.id);
      if (!found) throw httpError(404, 'No such conversation');
      return {
        messages: found.map(({ citations, ...message }) => ({
          ...message,
          sources: (citations ?? []) as Sources,
        })),
      };
    },
  );
};
