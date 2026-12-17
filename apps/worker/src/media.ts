import { execFile } from 'node:child_process';
import { createReadStream, createWriteStream, rmSync } from 'node:fs';
import { mkdtemp, open, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { GetObjectCommand, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { and, createDb, eq, inArray, mediaFiles, meetings } from '@meetmind/db';
import { UnrecoverableError } from 'bullmq';
import type { Handler } from './processing.js';

const run = promisify(execFile);

const CHUNK_S = 10 * 60;
export const OVERLAP_S = 3; // so a word cut at one chunk's end is whole in the next
const MAX_HOURS = 4;
const RATE = 16_000;
const BYTES_PER_S = RATE * 2; // 16-bit mono
const PEAKS = 2000;

// The upload is untrusted: without these, ffmpeg will follow playlists to other files or URLs.
const SAFE_INPUT = ['-protocol_whitelist', 'file', '-format_whitelist', 'mov,mp3,wav,matroska,ogg'];

/** Runs ffmpeg or ffprobe. A non-zero exit means the file is bad, so it is not retried. */
async function av(tool: 'ffmpeg' | 'ffprobe', args: string[], signal: AbortSignal) {
  try {
    return (await run(tool, ['-v', 'error', ...args], { signal })).stdout;
  } catch (error) {
    const { code, stderr } = error as { code?: unknown; stderr?: string };
    if (signal.aborted || typeof code !== 'number') throw error;
    console.error(`worker: ${tool} failed: ${stderr?.slice(-2000)}`);
    throw new UnrecoverableError('Not a readable audio or video file');
  }
}

/** The loudest sample (0 to 1) in each of up to PEAKS equal slices, for drawing a waveform. */
async function peaks(pcm: string, bytes: number) {
  const slice = Buffer.alloc(Math.ceil(bytes / 2 / PEAKS) * 2);
  const result: number[] = [];
  const file = await open(pcm);
  try {
    let read: number;
    while ((read = (await file.read(slice)).bytesRead) > 0) {
      let max = 0;
      for (let i = 0; i + 1 < read; i += 2) max = Math.max(max, Math.abs(slice.readInt16LE(i)));
      result.push(Math.round((max / 32768) * 1000) / 1000);
    }
  } finally {
    await file.close();
  }
  return result;
}

/** Where each chunk starts, in seconds. Short recordings are not split. */
function chunkStarts(seconds: number) {
  if (seconds <= CHUNK_S) return [];
  const starts = [0];
  while (starts.at(-1)! + CHUNK_S < seconds) starts.push(starts.at(-1)! + CHUNK_S - OVERLAP_S);
  return starts;
}

export function mediaStage(deps: {
  db: ReturnType<typeof createDb>;
  s3: S3Client;
  bucket: string;
}): Handler {
  const { db, s3, bucket } = deps;

  return async ({ meetingId, workspaceId }, signal) => {
    const owned = and(eq(mediaFiles.meetingId, meetingId), eq(mediaFiles.workspaceId, workspaceId));
    const [raw] = await db
      .select()
      .from(mediaFiles)
      .where(and(owned, eq(mediaFiles.kind, 'raw')));
    if (!raw) throw new UnrecoverableError('The meeting has no recording');
    const prefix = posix.dirname(raw.storageKey);

    const dir = await mkdtemp(join(tmpdir(), 'meetmind-media-'));
    // A forced shutdown calls process.exit, which skips `finally`.
    const removeOnExit = () => rmSync(dir, { recursive: true, force: true });
    process.once('exit', removeOnExit);
    try {
      const input = join(dir, 'raw');
      const { Body } = await s3.send(
        new GetObjectCommand({ Bucket: bucket, Key: raw.storageKey }),
        { abortSignal: signal },
      );
      await pipeline(Body as NodeJS.ReadableStream, createWriteStream(input), { signal });

      const probe = await av(
        'ffprobe',
        [...SAFE_INPUT, '-show_entries', 'stream=codec_type,codec_name', '-of', 'json', input],
        signal,
      );
      const { streams = [] } = JSON.parse(probe) as {
        streams?: { codec_type?: string; codec_name?: string }[];
      };
      if (!streams.some((s) => s.codec_type === 'audio')) {
        throw new UnrecoverableError('The file has no audio');
      }
      console.log(`worker: ${meetingId} has ${streams.map((s) => s.codec_name).join(', ')}`);

      // Decoded once to plain samples: every output is cut from this, and its size is the
      // real duration (browser recordings often carry none). -t stops a file that expands
      // far past the limit from filling the disk.
      const pcm = join(dir, 'audio.pcm');
      const samples = ['-f', 's16le', '-ar', String(RATE), '-ac', '1'];
      await av(
        'ffmpeg',
        [...SAFE_INPUT, '-i', input, '-map', '0:a:0', '-t', String(MAX_HOURS * 3600 + 1)].concat(
          samples,
          pcm,
        ),
        signal,
      );
      const { size: bytes } = await stat(pcm);
      const seconds = bytes / BYTES_PER_S;
      if (!bytes) throw new UnrecoverableError('The file has no audio');
      if (seconds > MAX_HOURS * 3600) {
        throw new UnrecoverableError(`Recordings can be at most ${MAX_HOURS} hours long`);
      }

      /** Encodes all of the audio, or a slice of it, to Opus and stores it. */
      const store = async (name: string, slice: string[]) => {
        const out = join(dir, 'out.webm');
        await av(
          'ffmpeg',
          ['-y', ...samples, ...slice, '-i', pcm, '-c:a', 'libopus', '-b:a', '32k', out],
          signal,
        );
        const { size } = await stat(out);
        const storageKey = `${prefix}/${name}`;
        await s3.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: storageKey,
            Body: createReadStream(out),
            ContentLength: size,
            ContentType: 'audio/webm',
          }),
          { abortSignal: signal },
        );
        return { workspaceId, meetingId, storageKey, mime: 'audio/webm', size };
      };

      const files: (typeof mediaFiles.$inferInsert)[] = [
        { ...(await store('audio.webm', [])), kind: 'audio' },
      ];
      for (const [i, start] of chunkStarts(seconds).entries()) {
        const slice = ['-ss', String(start), '-t', String(CHUNK_S)];
        files.push({
          ...(await store(`chunks/${i}.webm`, slice)),
          kind: 'chunk',
          offsetMs: start * 1000,
        });
      }
      // shortcut: found by its fixed name, no media_files row; add a kind if keys ever vary.
      await s3.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: `${prefix}/peaks.json`,
          Body: JSON.stringify(await peaks(pcm, bytes)),
          ContentType: 'application/json',
        }),
        { abortSignal: signal },
      );

      signal.throwIfAborted();
      await db.transaction(async (tx) => {
        // A retry replaces what an earlier attempt recorded.
        await tx.delete(mediaFiles).where(and(owned, inArray(mediaFiles.kind, ['audio', 'chunk'])));
        await tx.insert(mediaFiles).values(files);
        await tx
          .update(meetings)
          .set({ durationMs: Math.round(seconds * 1000) })
          .where(and(eq(meetings.id, meetingId), eq(meetings.workspaceId, workspaceId)));
      });
    } finally {
      process.off('exit', removeOnExit);
      await rm(dir, { recursive: true, force: true });
    }
  };
}
