import {
  createdMeetingSchema,
  createMeetingSchema,
  meetingListSchema,
  renameSpeakerSchema,
  transcriptViewSchema,
  uploadPlanSchema,
} from '@meetmind/shared';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Auth } from '../auth.js';
import { httpError, problemSchema } from '../problem.js';
import type { MeetingRepository } from '../repositories/meetings.js';
import type { WorkspaceRepository } from '../repositories/workspaces.js';
import { requireAuth } from '../require-auth.js';
import type { UploadService } from '../services/uploads.js';

const params = z.object({ id: z.uuid() });

// Runs after requireAuth.
const requireWriter = async (request: FastifyRequest) => {
  if (request.workspace.role === 'viewer') throw httpError(403, 'Viewers cannot make changes');
};

export const meetingRoutes: FastifyPluginAsyncZod<{
  auth: Auth;
  workspaces: WorkspaceRepository;
  meetings: MeetingRepository;
  uploads: UploadService;
}> = async (app, { auth, workspaces, meetings, uploads }) => {
  const writer = [requireAuth(auth, workspaces), requireWriter];

  app.post(
    '/meetings',
    {
      preHandler: writer,
      schema: {
        tags: ['meetings'],
        summary: 'Create a meeting and get URLs to upload its recording straight to storage',
        body: createMeetingSchema,
        response: { 201: createdMeetingSchema },
      },
    },
    async (request, reply) =>
      reply.code(201).send(
        await uploads.create({
          ...request.body,
          workspaceId: request.workspaceId,
          userId: request.user.id,
        }),
      ),
  );

  app.post(
    '/meetings/:id/upload-url',
    {
      preHandler: writer,
      schema: {
        tags: ['meetings'],
        summary: 'Fresh URLs to retry or resume an unfinished upload',
        params,
        response: { 200: uploadPlanSchema },
      },
    },
    async (request) => uploads.plan(request.params.id, request.workspaceId),
  );

  app.post(
    '/meetings/:id/upload-complete',
    {
      preHandler: writer,
      schema: {
        tags: ['meetings'],
        summary: 'Verify the stored file and queue the meeting',
        params,
        response: { 204: z.null() },
      },
    },
    async (request, reply) => {
      await uploads.complete(request.params.id, request.workspaceId);
      return reply.code(204).send(null);
    },
  );

  app.get(
    '/meetings/:id/transcript',
    {
      preHandler: requireAuth(auth, workspaces),
      schema: {
        tags: ['meetings'],
        summary: 'The transcript and who spoke',
        params,
        response: { 200: transcriptViewSchema },
      },
    },
    async (request) => {
      const found = await meetings.transcript(request.params.id, request.workspaceId);
      if (!found) throw httpError(404, 'No such meeting');
      return found;
    },
  );

  app.patch(
    '/meetings/:id/speakers/:speakerId',
    {
      preHandler: writer,
      schema: {
        tags: ['meetings'],
        summary: 'Name a speaker for the whole meeting',
        params: params.extend({ speakerId: z.uuid() }),
        body: renameSpeakerSchema,
        response: { 204: z.null() },
      },
    },
    async (request, reply) => {
      const { id: meetingId, speakerId } = request.params;
      const ids = { meetingId, speakerId, workspaceId: request.workspaceId };
      if (!(await meetings.renameSpeaker(ids, request.body.name || null))) {
        throw httpError(404, 'No such speaker');
      }
      return reply.code(204).send(null);
    },
  );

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
      return {
        items: rows.map(({ meeting, transcriptionProvider }) => ({
          ...meeting,
          transcriptionProvider,
          createdAt: meeting.createdAt.toISOString(),
        })),
      };
    },
  );
};
