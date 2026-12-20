import { GetObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { posix } from 'node:path';

// Longer than the longest recording, so seeking keeps working while someone listens.
const URL_TTL_SECONDS = 6 * 60 * 60;

export const playbackService =
  (s3: S3Client, bucket: string) =>
  async (audioKey: string, ttl = URL_TTL_SECONDS) => {
    const url = await getSignedUrl(s3, new GetObjectCommand({ Bucket: bucket, Key: audioKey }), {
      expiresIn: Math.max(1, ttl),
    });
    // Written next to the audio by the worker. Without it the player just has no waveform.
    const peaks = await s3
      .send(new GetObjectCommand({ Bucket: bucket, Key: `${posix.dirname(audioKey)}/peaks.json` }))
      .then(async ({ Body }) => JSON.parse(await Body!.transformToString()) as number[])
      .catch((error: { name?: string }) => {
        if (error.name === 'NoSuchKey') return [];
        throw error;
      });
    return { url, peaks };
  };

export type PlaybackService = ReturnType<typeof playbackService>;
