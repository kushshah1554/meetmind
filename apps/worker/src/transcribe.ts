import { request } from 'node:http';
import { text } from 'node:stream/consumers';
import { and, asc, createDb, eq, inArray, mediaFiles } from '@meetmind/db';
import { UnrecoverableError } from 'bullmq';
import { z } from 'zod';
import type { Handler } from './processing.js';

const transcriptSchema = z.object({
  language: z.string(),
  segments: z.array(
    z.object({
      start_ms: z.number(),
      end_ms: z.number(),
      text: z.string(),
      avg_logprob: z.number(),
      words: z.array(
        z.object({
          start_ms: z.number(),
          end_ms: z.number(),
          word: z.string(),
          probability: z.number(),
        }),
      ),
    }),
  ),
});

// Not fetch: it gives up after 5 minutes without an answer, and a chunk can take longer.
function postJson(url: URL, body: unknown, signal: AbortSignal) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const headers = { 'content-type': 'application/json' };
    const req = request(url, { method: 'POST', headers, signal }, (res) => {
      text(res).then((answer) => resolve({ status: res.statusCode!, body: answer }), reject);
    });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}

export function transcribeStage(deps: { db: ReturnType<typeof createDb>; url: string }): Handler {
  const { db, url } = deps;

  return async ({ meetingId, workspaceId }, signal) => {
    const files = await db
      .select()
      .from(mediaFiles)
      .where(
        and(
          eq(mediaFiles.meetingId, meetingId),
          eq(mediaFiles.workspaceId, workspaceId),
          inArray(mediaFiles.kind, ['audio', 'chunk']),
        ),
      )
      .orderBy(asc(mediaFiles.offsetMs));
    // Long recordings are transcribed chunk by chunk, short ones in one piece.
    const chunks = files.filter((f) => f.kind === 'chunk');
    const parts = chunks.length ? chunks : files;
    if (!parts.length) throw new UnrecoverableError('The meeting has no processed audio');

    let segments = 0;
    for (const part of parts) {
      const response = await postJson(
        new URL('/transcribe', url),
        { storage_key: part.storageKey, offset_ms: part.offsetMs ?? 0 },
        signal,
      );
      if (response.status !== 200) {
        const message = `Transcription service answered ${response.status}`;
        // These will not change on a second try.
        if (response.status === 404 || response.status === 422) {
          throw new UnrecoverableError(message);
        }
        throw new Error(message);
      }
      const transcript = transcriptSchema.parse(JSON.parse(response.body));
      segments += transcript.segments.length;
    }
    // Day 12 merges the chunks' overlaps and saves the segments.
    console.log(
      `worker: ${meetingId} transcribed, ${segments} segments from ${parts.length} parts`,
    );
  };
}
