import {
  createdMeetingSchema,
  createMeetingSchema,
  editActionItemSchema,
  meetingAudioSchema,
  meetingListSchema,
  renameSpeakerSchema,
  transcriptViewSchema,
  uploadPlanSchema,
} from '@meetmind/shared';
import type { FastifyRequest } from 'fastify';
import type { OutgoingHttpHeaders } from 'node:http';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { PARTS, type Part, type Stage, type StageData } from '@meetmind/shared/queue';
import { z } from 'zod';
import type { Auth } from '../auth.js';
import { httpError, problemSchema } from '../problem.js';
import type { MeetingRepository } from '../repositories/meetings.js';
import type { WorkspaceRepository } from '../repositories/workspaces.js';
import { perUser, requireAuth, requireWriter } from '../require-auth.js';
import { meetingMarkdown } from '../services/export.js';
import type { PlaybackService } from '../services/playback.js';
import type { ProgressFeed } from '../services/progress.js';
import type { UploadService } from '../services/uploads.js';

const params = z.object({ id: z.uuid() });
// Keeps proxies from closing a quiet stream.
const PING_MS = 15_000;
// Then the browser reconnects by itself, which checks the session again.
const STREAM_MS = 10 * 60_000;

export const meetingRoutes: FastifyPluginAsyncZod<{
  auth: Auth;
  workspaces: WorkspaceRepository;
  meetings: MeetingRepository;
  uploads: UploadService;
  playback: PlaybackService;
  feed: ProgressFeed;
  /** Adds a job that runs one analysis part again. */
  regenerate: (data: StageData & { part: Part }) => Promise<unknown>;
  /** Adds a job that brings the search index up to date with a correction. */
  reindex: (data: StageData) => Promise<unknown>;
  /** Runs the given failed stages of a meeting again. */
  retry: (data: StageData, stages: Stage[]) => Promise<unknown>;
}> = async (app, options) => {
  const { auth, workspaces, meetings, uploads, playback, feed, regenerate, reindex, retry } =
    options;
  const writer = [requireAuth(auth, workspaces), requireWriter];
  // The correction is already saved, so a queue that is down must not report it as failed.
  const refresh = (request: FastifyRequest, meetingId: string) =>
    reindex({ meetingId, workspaceId: request.workspaceId }).catch((err) =>
      request.log.warn({ err }, 'could not queue re-indexing'),
    );

  app.post(
    '/meetings',
    {
      preHandler: writer,
      // Per person, not per address: one account must not fill the storage from many.
      config: { rateLimit: { ...perUser, max: 20, timeWindow: '1 hour' } },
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
    '/meetings/sample',
    {
      preHandler: writer,
      schema: {
        tags: ['meetings'],
        summary: 'Add a short sample meeting to look around with',
        response: { 201: z.object({ meetingId: z.string() }) },
      },
    },
    async (request, reply) => {
      const meetingId = await meetings.createSample(request.workspaceId, request.user.id);
      await refresh(request, meetingId);
      return reply.code(201).send({ meetingId });
    },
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

  app.delete(
    '/meetings/:id',
    {
      preHandler: writer,
      schema: {
        tags: ['meetings'],
        summary: 'Delete a meeting with its recording, transcript, summaries and search index',
        params,
        response: { 204: z.null() },
      },
    },
    async (request, reply) => {
      await uploads.remove(request.params.id, request.workspaceId);
      return reply.code(204).send(null);
    },
  );

  app.post(
    '/meetings/:id/retry',
    {
      preHandler: writer,
      schema: {
        tags: ['meetings'],
        summary: 'Run the stages of a failed meeting again',
        params,
        response: { 202: z.null() },
      },
    },
    async (request, reply) => {
      const ids = { meetingId: request.params.id, workspaceId: request.workspaceId };
      const stages = await meetings.queueRetry(ids);
      if (!stages) throw httpError(409, 'Only a meeting that failed can be retried');
      try {
        await retry(ids, stages);
      } catch (error) {
        await meetings.failRetry(ids, stages);
        throw error;
      }
      return reply.code(202).send(null);
    },
  );

  app.post(
    '/meetings/:id/parts/:part/regenerate',
    {
      preHandler: writer,
      schema: {
        tags: ['meetings'],
        summary: 'Run the summary, action items or decisions again, as a new version',
        params: params.extend({ part: z.enum(PARTS) }),
        response: { 202: z.null() },
      },
    },
    async (request, reply) => {
      const { id, part } = request.params;
      const ids = { meetingId: id, workspaceId: request.workspaceId };
      const queued = await meetings.queuePart(ids, part);
      if (queued === 'missing') throw httpError(404, 'No such meeting');
      if (queued === 'not-ready') throw httpError(409, 'The meeting is still being processed');
      if (queued === 'busy') throw httpError(409, 'This part is already running');
      try {
        await regenerate({ ...ids, part });
      } catch (error) {
        await meetings.failPart(ids, part);
        throw error;
      }
      return reply.code(202).send(null);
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

  app.get(
    '/meetings/:id/events',
    {
      preHandler: requireAuth(auth, workspaces),
      schema: {
        tags: ['meetings'],
        summary: 'Server-Sent Events: the processing progress, now and on every change',
        params,
      },
    },
    async (request, reply) => {
      const read = () => meetings.progress(request.params.id, request.workspaceId);
      if (!(await read())) throw httpError(404, 'No such meeting');

      reply.hijack();
      const stream = reply.raw;
      if (stream.destroyed) return;
      stream.writeHead(200, {
        ...(reply.getHeaders() as OutgoingHttpHeaders),
        'content-type': 'text/event-stream',
        // no-transform: the Next.js proxy would otherwise compress, and so hold back, events.
        'cache-control': 'no-cache, no-transform',
      });
      // One read at a time, so an older answer never lands after a newer one.
      let last = Promise.resolve();
      const changed = () => {
        last = last
          .then(async () => {
            const now = await read();
            if (now && !stream.writableEnded) stream.write(`data: ${JSON.stringify(now)}\n\n`);
          })
          .catch((err) => {
            request.log.warn({ err }, 'progress stream failed');
            stream.end(); // the browser reconnects
          });
      };
      const end = () => void stream.end();
      const stop = feed.watch(request.params.id, { changed, end });
      const ping = setInterval(() => stream.write(': ping\n\n'), PING_MS);
      const expiry = setTimeout(end, STREAM_MS);
      stream.on('close', () => {
        stop();
        clearInterval(ping);
        clearTimeout(expiry);
      });
      changed();
    },
  );

  app.get(
    '/meetings/:id/audio',
    {
      preHandler: requireAuth(auth, workspaces),
      schema: {
        tags: ['meetings'],
        summary: 'A temporary link to play the recording, and its waveform',
        params,
        response: { 200: meetingAudioSchema },
      },
    },
    async (request) => {
      const key = await meetings.audioKey(request.params.id, request.workspaceId);
      if (!key) throw httpError(404, 'No audio for this meeting');
      return playback(key);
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
      await refresh(request, meetingId);
      return reply.code(204).send(null);
    },
  );

  const itemParams = params.extend({ itemId: z.uuid() });
  app.patch(
    '/meetings/:id/action-items/:itemId',
    {
      preHandler: writer,
      schema: {
        tags: ['meetings'],
        summary: 'Correct an action item: its text, owner, deadline or whether it is done',
        params: itemParams,
        body: editActionItemSchema,
        response: { 204: z.null() },
      },
    },
    async (request, reply) => {
      const { id: meetingId, itemId } = request.params;
      const ids = { meetingId, itemId, workspaceId: request.workspaceId };
      if (!(await meetings.editActionItem(ids, request.body))) {
        throw httpError(404, 'No such action item');
      }
      await refresh(request, meetingId);
      return reply.code(204).send(null);
    },
  );

  app.delete(
    '/meetings/:id/action-items/:itemId',
    {
      preHandler: writer,
      schema: {
        tags: ['meetings'],
        summary: 'Delete an action item',
        params: itemParams,
        response: { 204: z.null() },
      },
    },
    async (request, reply) => {
      const { id: meetingId, itemId } = request.params;
      const ids = { meetingId, itemId, workspaceId: request.workspaceId };
      if (!(await meetings.deleteActionItem(ids))) throw httpError(404, 'No such action item');
      return reply.code(204).send(null);
    },
  );

  app.get(
    '/meetings/:id/export',
    {
      preHandler: requireAuth(auth, workspaces),
      schema: { tags: ['meetings'], summary: 'The meeting as a Markdown file', params },
    },
    async (request, reply) => {
      const found = await meetings.transcript(request.params.id, request.workspaceId);
      if (!found) throw httpError(404, 'No such meeting');
      // Letters and digits only, so the title cannot break out of the header.
      const file = found.title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'meeting';
      return reply
        .type('text/markdown; charset=utf-8')
        .header(
          'content-disposition',
          `attachment; filename*=UTF-8''${encodeURIComponent(file)}.md`,
        )
        .send(meetingMarkdown(found));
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
