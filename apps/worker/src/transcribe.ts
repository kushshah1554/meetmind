import {
  and,
  asc,
  createDb,
  eq,
  inArray,
  mediaFiles,
  processingJobs,
  transcriptSegments,
} from '@meetmind/db';
import { UnrecoverableError } from 'bullmq';
import { OVERLAP_S } from './media.js';
import { mergeParts } from './merge.js';
import type { Handler } from './processing.js';
import type { Segment, TranscriptionProvider } from './providers.js';

export function transcribeStage(deps: {
  db: ReturnType<typeof createDb>;
  provider: TranscriptionProvider;
}): Handler {
  const { db, provider } = deps;

  return async ({ meetingId, workspaceId }, signal, checkpoint) => {
    // Recorded before the work, so a failed or waiting job also says who it was using.
    await db
      .update(processingJobs)
      .set({ provider: provider.name })
      .where(
        and(
          eq(processingJobs.meetingId, meetingId),
          eq(processingJobs.workspaceId, workspaceId),
          eq(processingJobs.stage, 'transcribe'),
        ),
      );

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
    const audio = chunks.length ? chunks : files;
    if (!audio.length) throw new UnrecoverableError('The meeting has no processed audio');

    console.log(`worker: ${meetingId} transcribing with ${provider.name}`);
    const parts = [];
    for (const file of audio) {
      const part = { storageKey: file.storageKey, offsetMs: file.offsetMs ?? 0 };
      // Kept on the job, so a delayed or retried job does not pay for finished chunks again.
      const key = `${provider.name}:${part.storageKey}`;
      let segments = checkpoint.done[key] as Segment[] | undefined;
      if (!segments) {
        segments = await provider.transcribe(part, signal);
        await checkpoint.save(key, segments);
      }
      parts.push({ offsetMs: part.offsetMs, segments });
    }

    const rows = mergeParts(parts, OVERLAP_S * 1000).map(
      ({ startMs, endMs, text, confidence }) => ({
        workspaceId,
        meetingId,
        startMs,
        endMs,
        text,
        confidence,
      }),
    );
    signal.throwIfAborted();
    // Replaced as a whole, so running the job again cannot duplicate anything.
    await db.transaction(async (tx) => {
      await tx
        .delete(transcriptSegments)
        .where(
          and(
            eq(transcriptSegments.meetingId, meetingId),
            eq(transcriptSegments.workspaceId, workspaceId),
          ),
        );
      if (rows.length) await tx.insert(transcriptSegments).values(rows);
    });
    console.log(`worker: ${meetingId} saved ${rows.length} segments`);
  };
}
