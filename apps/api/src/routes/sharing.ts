import {
  changeRoleSchema,
  createdShareSchema,
  createInviteSchema,
  createShareSchema,
  inviteSchema,
  memberListSchema,
  retentionSchema,
  sharedMeetingSchema,
  shareListSchema,
  tokenSchema,
} from '@meetmind/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Auth } from '../auth.js';
import { httpError } from '../problem.js';
import type { MeetingRepository } from '../repositories/meetings.js';
import type { SharingRepository } from '../repositories/sharing.js';
import type { WorkspaceRepository } from '../repositories/workspaces.js';
import { requireAuth, requireOwner, requireWriter } from '../require-auth.js';
import type { PlaybackService } from '../services/playback.js';
import { hashToken, newToken } from '../services/tokens.js';

const INVITE_DAYS = 7;
// An audio link given out cannot be taken back, so it is short.
const SHARED_AUDIO_SECONDS = 60 * 60;
const meetingParams = z.object({ id: z.uuid() });
const memberParams = z.object({ userId: z.uuid() });
const limit = { rateLimit: { max: 30, timeWindow: '1 minute' } };

export const sharingRoutes: FastifyPluginAsyncZod<{
  auth: Auth;
  workspaces: WorkspaceRepository;
  meetings: MeetingRepository;
  sharing: SharingRepository;
  playback: PlaybackService;
}> = async (app, { auth, workspaces, meetings, sharing, playback }) => {
  const signedIn = requireAuth(auth, workspaces);
  const writer = [signedIn, requireWriter];
  const owner = [signedIn, requireOwner];

  /** A personal workspace shares its owner's id, and always stays theirs. */
  function changeable(workspaceId: string, userId: string) {
    if (userId === workspaceId) throw httpError(409, 'This workspace belongs to that person');
  }

  app.patch(
    '/workspace',
    {
      preHandler: owner,
      schema: {
        tags: ['workspace'],
        summary: 'Delete recordings older than this many days (null keeps them)',
        body: retentionSchema,
        response: { 204: z.null() },
      },
    },
    async (request, reply) => {
      await workspaces.setRetention(request.workspaceId, request.body.audioRetentionDays);
      return reply.code(204).send(null);
    },
  );

  app.get(
    '/workspace/members',
    {
      preHandler: owner,
      schema: {
        tags: ['workspace'],
        summary: 'Who is in the current workspace',
        response: { 200: memberListSchema },
      },
    },
    async (request) => ({ items: await sharing.members(request.workspaceId) }),
  );

  app.patch(
    '/workspace/members/:userId',
    {
      preHandler: owner,
      schema: {
        tags: ['workspace'],
        summary: "Change a member's role",
        params: memberParams,
        body: changeRoleSchema,
        response: { 204: z.null() },
      },
    },
    async (request, reply) => {
      const { userId } = request.params;
      changeable(request.workspaceId, userId);
      if (!(await sharing.setRole(request.workspaceId, userId, request.body.role))) {
        throw httpError(404, 'No such member');
      }
      return reply.code(204).send(null);
    },
  );

  app.delete(
    '/workspace/members/:userId',
    {
      preHandler: owner,
      schema: {
        tags: ['workspace'],
        summary: 'Remove a member',
        params: memberParams,
        response: { 204: z.null() },
      },
    },
    async (request, reply) => {
      const { userId } = request.params;
      changeable(request.workspaceId, userId);
      if (!(await sharing.removeMember(request.workspaceId, userId))) {
        throw httpError(404, 'No such member');
      }
      return reply.code(204).send(null);
    },
  );

  app.post(
    '/workspace/invites',
    {
      preHandler: owner,
      schema: {
        tags: ['workspace'],
        summary: 'A link that lets one person join, for 7 days',
        body: createInviteSchema,
        response: { 201: inviteSchema },
      },
    },
    async (request, reply) => {
      const { token, tokenHash, expiresAt } = newToken(INVITE_DAYS);
      const { workspaceId, body } = request;
      await sharing.createInvite({ workspaceId, role: body.role, tokenHash, expiresAt });
      return reply.code(201).send({ token, expiresAt: expiresAt.toISOString() });
    },
  );

  app.delete(
    '/workspace/invites',
    {
      preHandler: owner,
      schema: {
        tags: ['workspace'],
        summary: 'Stop every unused invite link from working',
        response: { 204: z.null() },
      },
    },
    async (request, reply) => {
      await sharing.revokeInvites(request.workspaceId);
      return reply.code(204).send(null);
    },
  );

  app.post(
    '/invites/accept',
    {
      preHandler: signedIn,
      config: limit,
      schema: {
        tags: ['workspace'],
        summary: 'Join the workspace an invite link is for',
        body: tokenSchema,
        response: { 200: z.object({ workspaceId: z.string() }) },
      },
    },
    async (request) => {
      const workspaceId = await sharing.accept(hashToken(request.body.token), request.user.id);
      if (!workspaceId) throw httpError(404, 'This invite link has expired or was already used');
      return { workspaceId };
    },
  );

  app.get(
    '/meetings/:id/shares',
    {
      preHandler: writer,
      schema: {
        tags: ['sharing'],
        summary: 'The share links of a meeting that still work',
        params: meetingParams,
        response: { 200: shareListSchema },
      },
    },
    async (request) => {
      const ids = { workspaceId: request.workspaceId, meetingId: request.params.id };
      const rows = await sharing.listShares(ids);
      return { items: rows.map((r) => ({ ...r, expiresAt: r.expiresAt.toISOString() })) };
    },
  );

  app.post(
    '/meetings/:id/shares',
    {
      preHandler: writer,
      schema: {
        tags: ['sharing'],
        summary: 'A link that lets anyone holding it read this meeting',
        params: meetingParams,
        body: createShareSchema,
        response: { 201: createdShareSchema },
      },
    },
    async (request, reply) => {
      const ids = { workspaceId: request.workspaceId, meetingId: request.params.id };
      if (!(await meetings.progress(ids.meetingId, ids.workspaceId))) {
        throw httpError(404, 'No such meeting');
      }
      const { days, hideAudio } = request.body;
      const { token, tokenHash, expiresAt } = newToken(days);
      const { id } = await sharing.createShare({ ...ids, tokenHash, hideAudio, expiresAt });
      return reply.code(201).send({ id, token, hideAudio, expiresAt: expiresAt.toISOString() });
    },
  );

  app.delete(
    '/meetings/:id/shares/:shareId',
    {
      preHandler: writer,
      schema: {
        tags: ['sharing'],
        summary: 'Stop a share link from working',
        params: meetingParams.extend({ shareId: z.uuid() }),
        response: { 204: z.null() },
      },
    },
    async (request, reply) => {
      const ids = { workspaceId: request.workspaceId, meetingId: request.params.id };
      if (!(await sharing.revokeShare(ids, request.params.shareId))) {
        throw httpError(404, 'No such link');
      }
      return reply.code(204).send(null);
    },
  );

  // No sign-in: the token is the permission. In the body, so it is not written to any log.
  app.post(
    '/share',
    {
      config: limit,
      schema: {
        tags: ['sharing'],
        summary: 'The meeting a share link is for, read only',
        body: tokenSchema,
        response: { 200: sharedMeetingSchema },
      },
    },
    async (request) => {
      const link = await sharing.findShare(hashToken(request.body.token));
      const view = link && (await meetings.transcript(link.meetingId, link.workspaceId));
      if (!link || !view) throw httpError(404, 'This link does not work any more');
      const key = link.hideAudio
        ? undefined
        : await meetings.audioKey(link.meetingId, link.workspaceId);
      const left = Math.floor((link.expiresAt.getTime() - Date.now()) / 1000);
      return {
        ...view,
        audio: key ? await playback(key, Math.min(SHARED_AUDIO_SECONDS, left)) : null,
        expiresAt: link.expiresAt.toISOString(),
      };
    },
  );
};
