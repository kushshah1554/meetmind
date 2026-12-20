import { trackerQuerySchema, trackerSchema } from '@meetmind/shared';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Auth } from '../auth.js';
import type { MeetingRepository } from '../repositories/meetings.js';
import type { WorkspaceRepository } from '../repositories/workspaces.js';
import { requireAuth } from '../require-auth.js';
import { toCsv, toIcs } from '../services/tracker-export.js';

const FORMATS = {
  csv: { type: 'text/csv; charset=utf-8', write: toCsv },
  ics: { type: 'text/calendar; charset=utf-8', write: toIcs },
};

export const actionItemRoutes: FastifyPluginAsyncZod<{
  auth: Auth;
  workspaces: WorkspaceRepository;
  meetings: MeetingRepository;
}> = async (app, { auth, workspaces, meetings }) => {
  const preHandler = requireAuth(auth, workspaces);

  function find(request: FastifyRequest, { status, mine }: z.infer<typeof trackerQuerySchema>) {
    // shortcut: owners are names, so two people called Ada share a list; link accounts to
    // speakers when that matters.
    const name = request.user.name.trim().toLowerCase();
    const owners = mine ? [name, name.split(/\s+/)[0]!] : undefined;
    return meetings.trackedItems(request.workspaceId, status, owners);
  }

  app.get(
    '/action-items',
    {
      preHandler,
      schema: {
        tags: ['action items'],
        summary: 'Action items from every meeting, overdue first',
        querystring: trackerQuerySchema,
        response: { 200: trackerSchema },
      },
    },
    async (request) => ({ items: await find(request, request.query) }),
  );

  app.get(
    '/action-items/export',
    {
      preHandler,
      schema: {
        tags: ['action items'],
        summary: 'The same list as a CSV file, or its due dates as a calendar file',
        querystring: trackerQuerySchema.extend({ format: z.enum(['csv', 'ics']) }),
      },
    },
    async (request, reply) => {
      const { format } = request.query;
      const { type, write } = FORMATS[format];
      return reply
        .type(type)
        .header('content-disposition', `attachment; filename="action-items.${format}"`)
        .send(write(await find(request, request.query)));
    },
  );
};
