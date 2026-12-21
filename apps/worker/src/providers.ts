import { request } from 'node:http';
import { text } from 'node:stream/consumers';
import { GetObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { UnrecoverableError } from 'bullmq';
import { z } from 'zod';
import { RateLimited } from './processing.js';
import { traceparent } from './telemetry.js';
import type { Turn } from './speakers.js';

/** All times are from the start of the meeting, not of the chunk. */
export type Word = { startMs: number; endMs: number; word: string };
export type Segment = {
  startMs: number;
  endMs: number;
  text: string;
  confidence: number; // 0 to 1
  words: Word[];
};
export type Part = { storageKey: string; offsetMs: number };
export type TranscriptionProvider = {
  name: 'local' | 'groq';
  transcribe(part: Part, signal: AbortSignal): Promise<Segment[]>;
};

export type Diarizer = (storageKey: string, signal: AbortSignal) => Promise<Turn[]>;

const localSchema = z.object({
  segments: z.array(
    z.object({
      start_ms: z.number(),
      end_ms: z.number(),
      text: z.string(),
      avg_logprob: z.number(),
      words: z.array(z.object({ start_ms: z.number(), end_ms: z.number(), word: z.string() })),
    }),
  ),
});

// Not fetch: it gives up after 5 minutes without an answer, and a chunk can take longer.
function postJson(url: URL, body: unknown, signal: AbortSignal) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    // The Python service logs the trace id, so a slow chunk there can be found from the trace.
    const trace = traceparent();
    const headers = { 'content-type': 'application/json', ...(trace && { traceparent: trace }) };
    const req = request(url, { method: 'POST', headers, signal }, (res) => {
      text(res).then((answer) => resolve({ status: res.statusCode!, body: answer }), reject);
    });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}

/** The Python service, which reads the audio from storage itself. */
export function localProvider(url: string): TranscriptionProvider {
  return {
    name: 'local',
    async transcribe({ storageKey, offsetMs }, signal) {
      const response = await postJson(
        new URL('/transcribe', url),
        { storage_key: storageKey, offset_ms: offsetMs },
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
      return localSchema.parse(JSON.parse(response.body)).segments.map((s) => ({
        startMs: s.start_ms,
        endMs: s.end_ms,
        text: s.text,
        confidence: Math.exp(s.avg_logprob),
        words: s.words.map((w) => ({ startMs: w.start_ms, endMs: w.end_ms, word: w.word })),
      }));
    },
  };
}

const groqWords = z.array(z.object({ word: z.string(), start: z.number(), end: z.number() }));
// Times are in seconds. Words come in one list beside the segments (the OpenAI shape).
const groqSchema = z.object({
  words: groqWords.default([]),
  segments: z.array(
    z.object({ start: z.number(), end: z.number(), text: z.string(), avg_logprob: z.number() }),
  ),
});

const GROQ_MAX_BYTES = 25_000_000;

/** Groq's hosted Whisper. The audio leaves this machine. */
export function groqProvider(options: {
  apiKey: string;
  s3: S3Client;
  bucket: string;
  baseUrl?: string;
}): TranscriptionProvider {
  const { apiKey, s3, bucket, baseUrl = 'https://api.groq.com/openai/v1' } = options;
  return {
    name: 'groq',
    async transcribe({ storageKey, offsetMs }, signal) {
      const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: storageKey }), {
        abortSignal: signal,
      });
      // A 10-minute Opus chunk is about 4 MB, so this only guards against a changed encoder.
      if (object.ContentLength! > GROQ_MAX_BYTES) {
        throw new UnrecoverableError('The audio is too large for Groq (25 MB)');
      }
      const form = new FormData();
      const bytes = await object.Body!.transformToByteArray();
      form.append('file', new Blob([Buffer.from(bytes)], { type: 'audio/webm' }), 'audio.webm');
      form.append('model', 'whisper-large-v3-turbo');
      form.append('response_format', 'verbose_json');
      form.append('timestamp_granularities[]', 'segment');
      form.append('timestamp_granularities[]', 'word');

      const response = await fetch(`${baseUrl}/audio/transcriptions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}` },
        body: form,
        signal,
      });
      if (response.status === 429) {
        const seconds = Number(response.headers.get('retry-after'));
        throw new RateLimited(seconds > 0 ? seconds * 1000 : 60_000);
      }
      if (!response.ok) {
        console.error(`worker: groq said ${(await response.text()).slice(0, 500)}`);
        const message = `Groq answered ${response.status}`;
        // A bad key or file stays bad; retry from Bull Board once it is fixed.
        if ([400, 401, 403, 413].includes(response.status)) throw new UnrecoverableError(message);
        throw new Error(message);
      }

      const { segments, words } = groqSchema.parse(await response.json());
      const at = (seconds: number) => offsetMs + Math.round(seconds * 1000);
      const result: Segment[] = segments.map((s) => ({
        startMs: at(s.start),
        endMs: at(s.end),
        text: s.text.trim(),
        confidence: Math.exp(s.avg_logprob),
        words: [],
      }));
      // Each word belongs to the last segment that starts before the word's middle.
      for (const w of words) {
        const word = { startMs: at(w.start), endMs: at(w.end), word: w.word.trim() };
        const middle = (word.startMs + word.endMs) / 2;
        (result.findLast((s) => s.startMs <= middle) ?? result[0])?.words.push(word);
      }
      return result;
    },
  };
}

/** Who spoke when, from the Python service. */
export function localDiarizer(url: string): Diarizer {
  return async (storageKey, signal) => {
    const response = await postJson(new URL('/diarize', url), { storage_key: storageKey }, signal);
    if (response.status !== 200) {
      throw new Error(`Diarization service answered ${response.status}`);
    }
    const schema = z.object({
      turns: z.array(z.object({ start_ms: z.number(), end_ms: z.number(), speaker: z.string() })),
    });
    return schema
      .parse(JSON.parse(response.body))
      .turns.map((t) => ({ startMs: t.start_ms, endMs: t.end_ms, speaker: t.speaker }));
  };
}
