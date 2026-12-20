import {
  emailDraftSchema,
  emailDraftsSchema,
  emailSchema,
  generateEmailSchema,
  saveEmailSchema,
  type EmailEvent,
} from '@meetmind/shared';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Auth } from '../auth.js';
import { httpError } from '../problem.js';
import type { EmailRepository } from '../repositories/emails.js';
import type { MeetingRepository } from '../repositories/meetings.js';
import type { WorkspaceRepository } from '../repositories/workspaces.js';
import { requireAuth } from '../require-auth.js';
import type { EmailWriter } from '../services/email.js';
import type { Mailer } from '../services/mailer.js';
import { streamEvents } from './event-stream.js';

const params = z.object({ id: z.uuid() });

export const emailRoutes: FastifyPluginAsyncZod<{
  auth: Auth;
  workspaces: WorkspaceRepository;
  meetings: MeetingRepository;
  emails: EmailRepository;
  write: EmailWriter;
  send: Mailer;
}> = async (app, { auth, workspaces, meetings, emails, write, send }) => {
  const reader = requireAuth(auth, workspaces);
  const writer = [
    reader,
    async (request: FastifyRequest) => {
      if (request.workspace.role === 'viewer') throw httpError(403, 'Viewers cannot make changes');
    },
  ];
  /** The meeting, or a 404 if it is not this workspace's. */
  async function meeting(meetingId: string, workspaceId: string) {
    const found = await meetings.transcript(meetingId, workspaceId);
    if (!found) throw httpError(404, 'No such meeting');
    return found;
  }

  app.get(
    '/meetings/:id/emails',
    {
      preHandler: reader,
      schema: {
        tags: ['emails'],
        summary: 'The follow-up email drafts of a meeting, newest first',
        params,
        response: { 200: emailDraftsSchema },
      },
    },
    async (request) => ({
      items: await emails.list({ workspaceId: request.workspaceId, meetingId: request.params.id }),
    }),
  );

  app.post(
    '/meetings/:id/emails/generate',
    {
      preHandler: writer,
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: {
        tags: ['emails'],
        summary: 'Server-Sent Events: a newly written draft, saved',
        params,
        body: generateEmailSchema,
      },
    },
    async (request, reply) => {
      const ids = { workspaceId: request.workspaceId, meetingId: request.params.id };
      const view = await meeting(ids.meetingId, ids.workspaceId);
      if (!view.summary && !view.actionItems.length && !view.decisions.length) {
        throw httpError(409, 'This meeting has no summary or action items to write about yet');
      }
      const { tone } = request.body;
      await streamEvents<EmailEvent>(request, reply, async function* (signal) {
        const email = await write(ids, view, { tone, sender: request.user.name }, signal);
        yield { type: 'draft', draft: await emails.save(ids, { tone, ...email }) };
      });
    },
  );

  app.post(
    '/meetings/:id/emails',
    {
      preHandler: writer,
      schema: {
        tags: ['emails'],
        summary: 'Save an edited draft as a new version',
        params,
        body: saveEmailSchema,
        response: { 201: emailDraftSchema },
      },
    },
    async (request, reply) => {
      const ids = { workspaceId: request.workspaceId, meetingId: request.params.id };
      await meeting(ids.meetingId, ids.workspaceId);
      return reply.code(201).send(await emails.save(ids, request.body));
    },
  );

  app.post(
    '/meetings/:id/emails/send-test',
    {
      preHandler: writer,
      config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
      schema: {
        tags: ['emails'],
        summary: 'Send the text to your own address, to see how it arrives',
        params,
        body: emailSchema,
        response: { 204: z.null() },
      },
    },
    async (request, reply) => {
      await meeting(request.params.id, request.workspaceId);
      // Only ever to the person who clicked: this cannot be used to write to others.
      const { subject, body: text } = request.body;
      await send({ to: request.user.email, subject, text });
      return reply.code(204).send(null);
    },
  );
};
