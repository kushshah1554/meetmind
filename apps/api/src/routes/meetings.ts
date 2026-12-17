import { meetingListSchema } from '@meetmind/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Auth } from '../auth.js';
import { problemSchema } from '../problem.js';
import type { MeetingRepository } from '../repositories/meetings.js';
import type { WorkspaceRepository } from '../repositories/workspaces.js';
import { requireAuth } from '../require-auth.js';

export const meetingRoutes: FastifyPluginAsyncZod<{
  auth: Auth;
  workspaces: WorkspaceRepository;
  meetings: MeetingRepository;
}> = async (app, { auth, workspaces, meetings }) => {
  app.get(
    '/meetings',
    {
      preHandler: requireAuth(auth, workspaces),
      schema: {
        tags: ['meetings'],
        summary: 'Meetings in the current workspace, newest first',
        response: { 200: meetingListSchema, 401: problemSchema },
      },
    },
    async (request) => {
      const rows = await meetings.list(request.workspaceId);
      return { items: rows.map((m) => ({ ...m, createdAt: m.createdAt.toISOString() })) };
    },
  );
};
