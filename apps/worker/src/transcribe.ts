import {
  and,
  asc,
  createDb,
  eq,
  inArray,
  mediaFiles,
  processingJobs,
  speakers,
  transcriptSegments,
} from '@meetmind/db';
import { UnrecoverableError } from 'bullmq';
import { OVERLAP_S } from './media.js';
import { mergeParts } from './merge.js';
import type { Handler } from './processing.js';
import type { Diarizer, Segment, TranscriptionProvider } from './providers.js';
import { traced, transcriptionRtf } from './telemetry.js';
import { assignSpeakers, type Labelled } from './speakers.js';

// Leaves room in the stage's own timeout, so a stuck diarization cannot fail the meeting.
const DIARIZE_TIMEOUT_MS = 60 * 60_000;

export function transcribeStage(deps: {
  db: ReturnType<typeof createDb>;
  provider: TranscriptionProvider;
  diarizer?: Diarizer;
  notify?: (meetingId: string) => void;
}): Handler {
  const { db, provider, diarizer, notify } = deps;

  return async ({ meetingId, workspaceId }, signal, checkpoint) => {
    const update = async (values: { provider?: string; progress: number | null }) => {
      await db
        .update(processingJobs)
        .set(values)
        .where(
          and(
            eq(processingJobs.meetingId, meetingId),
            eq(processingJobs.workspaceId, workspaceId),
            eq(processingJobs.stage, 'transcribe'),
          ),
        );
      notify?.(meetingId);
    };
    // Recorded before the work, so a failed or waiting job also says who it was using.
    await update({ provider: provider.name, progress: null });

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
        const started = performance.now();
        segments = await traced(meetingId, 'transcribe chunk', { provider: provider.name }, () =>
          provider.transcribe(part, signal),
        );
        // shortcut: the audio length is taken from the last word, so trailing silence makes the
        // factor look a little worse than it is; store the chunk length if that ever matters.
        const audioS = ((segments.at(-1)?.endMs ?? 0) - part.offsetMs) / 1000;
        if (audioS > 0) {
          transcriptionRtf.observe(
            { provider: provider.name },
            (performance.now() - started) / 1000 / audioS,
          );
        }
        await checkpoint.save(key, segments);
      }
      parts.push({ offsetMs: part.offsetMs, segments });
      // Counted in chunks: a recording in one piece has nothing to show in between.
      if (audio.length > 1) {
        await update({ progress: Math.round((parts.length / audio.length) * 100) });
      }
    }

    const merged = mergeParts(parts, OVERLAP_S * 1000);
    let segments: Labelled[] = merged.map((s) => ({ ...s, speaker: null }));
    let diarizationError: string | null = null;
    if (diarizer) {
      // Its own row, so the page can say what is taking the time.
      await db
        .insert(processingJobs)
        .values({ workspaceId, meetingId, stage: 'diarize', status: 'active', attempts: 1 })
        .onConflictDoUpdate({
          target: [processingJobs.meetingId, processingJobs.stage],
          set: { status: 'active', error: null },
        });
      notify?.(meetingId);
      try {
        const audio = files.find((f) => f.kind === 'audio')!;
        const timeout = AbortSignal.any([signal, AbortSignal.timeout(DIARIZE_TIMEOUT_MS)]);
        segments = assignSpeakers(
          merged,
          await traced(meetingId, 'diarize', {}, () => diarizer(audio.storageKey, timeout)),
        );
      } catch (error) {
        signal.throwIfAborted();
        // The transcript is worth keeping without names; the job records why there are none.
        diarizationError = (error as Error).message.slice(0, 1000);
        console.error(`worker: ${meetingId} has no speaker labels: ${diarizationError}`);
      }
    }

    signal.throwIfAborted();
    const meeting = { workspaceId, meetingId };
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
      // Existing speakers are kept, and with them the names people typed.
      const labels = [...new Set(segments.flatMap((s) => s.speaker ?? []))];
      if (labels.length) {
        await tx
          .insert(speakers)
          .values(labels.map((label) => ({ ...meeting, label })))
          .onConflictDoNothing();
      }
      const known = await tx.select().from(speakers).where(eq(speakers.meetingId, meetingId));
      const idOf = new Map(known.map((s) => [s.label, s.id]));
      const rows = segments.map(({ startMs, endMs, text, confidence, speaker }) => ({
        ...meeting,
        speakerId: speaker === null ? null : idOf.get(speaker),
        startMs,
        endMs,
        text,
        confidence,
      }));
      if (rows.length) await tx.insert(transcriptSegments).values(rows);
      if (diarizer) {
        const outcome = {
          status: diarizationError ? 'failed' : 'completed',
          error: diarizationError,
        };
        await tx
          .insert(processingJobs)
          .values({ ...meeting, stage: 'diarize', attempts: 1, ...outcome })
          .onConflictDoUpdate({
            target: [processingJobs.meetingId, processingJobs.stage],
            set: outcome,
          });
      }
    });
    console.log(`worker: ${meetingId} saved ${segments.length} segments`);
  };
}
