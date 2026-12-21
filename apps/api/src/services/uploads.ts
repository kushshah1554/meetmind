import { randomUUID } from 'node:crypto';
import {
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  AbortMultipartUploadCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  ListPartsCommand,
  PutObjectCommand,
  UploadPartCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { MULTIPART_THRESHOLD_BYTES, PART_SIZE_BYTES, uploadTypeFor } from '@meetmind/shared';
import { meetingFlow, type StageData } from '@meetmind/shared/queue';
import { httpError } from '../problem.js';
import type { MeetingRepository } from '../repositories/meetings.js';
import { looksLike } from './magic.js';

const URL_TTL_SECONDS = 15 * 60;
// Signing these headers makes storage itself refuse a different size or type.
const signing = (...headers: string[]) => ({
  expiresIn: URL_TTL_SECONDS,
  signableHeaders: new Set(headers),
});

type File = { storageKey: string; mime: string; size: number; uploadId: string | null };

const partCount = (size: number) => Math.ceil(size / PART_SIZE_BYTES);
const partLength = (size: number, number: number) =>
  Math.min(PART_SIZE_BYTES, size - (number - 1) * PART_SIZE_BYTES);
const named = (error: unknown, name: string) => (error as { name?: string }).name === name;

export function uploadService(
  meetings: MeetingRepository,
  s3: S3Client,
  bucket: string,
  enqueue: (flow: ReturnType<typeof meetingFlow>) => Promise<unknown>,
  /** Removes the meeting's stage jobs: their data holds finished chunks of transcript text. */
  dropJobs: (meetingId: string) => Promise<unknown>,
) {
  // Before the status changes: if Redis is down, the client can simply call complete again.
  const queueProcessing = async (data: StageData) => {
    await meetings.addStages(data);
    await enqueue(meetingFlow(data));
  };

  const openMultipart = async (file: Pick<File, 'storageKey' | 'mime'>) => {
    const { UploadId } = await s3.send(
      new CreateMultipartUploadCommand({
        Bucket: bucket,
        Key: file.storageKey,
        ContentType: file.mime,
      }),
    );
    return UploadId!;
  };

  /** Parts storage holds in full, or null if the multipart upload no longer exists. */
  const storedParts = async (file: File) => {
    try {
      // One page is enough: MAX_UPLOAD_BYTES / PART_SIZE_BYTES is far below 1000 parts.
      const { Parts = [] } = await s3.send(
        new ListPartsCommand({ Bucket: bucket, Key: file.storageKey, UploadId: file.uploadId! }),
      );
      return Parts.filter((p) => p.Size === partLength(file.size, p.PartNumber!));
    } catch (error) {
      if (named(error, 'NoSuchUpload')) return null;
      throw error;
    }
  };

  const urlsFor = async (file: File, uploaded: number[]) => {
    if (!file.uploadId) {
      const command = new PutObjectCommand({
        Bucket: bucket,
        Key: file.storageKey,
        ContentType: file.mime,
        ContentLength: file.size,
      });
      const url = await getSignedUrl(s3, command, signing('content-type', 'content-length'));
      return { type: 'single' as const, url, contentType: file.mime };
    }
    const missing = Array.from({ length: partCount(file.size) }, (_, i) => i + 1).filter(
      (number) => !uploaded.includes(number),
    );
    const parts = await Promise.all(
      missing.map(async (number) => {
        const command = new UploadPartCommand({
          Bucket: bucket,
          Key: file.storageKey,
          UploadId: file.uploadId!,
          PartNumber: number,
          ContentLength: partLength(file.size, number),
        });
        return { number, url: await getSignedUrl(s3, command, signing('content-length')) };
      }),
    );
    return { type: 'multipart' as const, partSize: PART_SIZE_BYTES, uploaded, parts };
  };

  const find = async (meetingId: string, workspaceId: string) => {
    const found = await meetings.findUpload(meetingId, workspaceId);
    if (!found) throw httpError(404, 'No such meeting');
    return found;
  };

  return {
    async create(input: { filename: string; size: number; workspaceId: string; userId: string }) {
      const meetingId = randomUUID();
      const file = {
        // Built from ids only, so a hostile filename never reaches storage.
        storageKey: `workspaces/${input.workspaceId}/meetings/${meetingId}/raw`,
        mime: uploadTypeFor(input.filename)!,
        size: input.size,
        uploadId: null as string | null,
      };
      if (file.size > MULTIPART_THRESHOLD_BYTES) file.uploadId = await openMultipart(file);
      await meetings.createUpload({
        ...file,
        meetingId,
        workspaceId: input.workspaceId,
        createdBy: input.userId,
        title: input.filename.replace(/\.[^.]*$/, '').trim() || 'Untitled meeting',
      });
      return { meetingId, upload: await urlsFor(file, []) };
    },

    async plan(meetingId: string, workspaceId: string) {
      const { status, file } = await find(meetingId, workspaceId);
      if (status !== 'uploading') throw httpError(409, 'This upload is already finished');
      if (!file.uploadId) return urlsFor(file, []);
      const parts = await storedParts(file);
      if (parts)
        return urlsFor(
          file,
          parts.map((p) => p.PartNumber!),
        );
      const uploadId = await openMultipart(file); // storage expired the old one
      await meetings.setUploadId(file.id, workspaceId, uploadId);
      return urlsFor({ ...file, uploadId }, []);
    },

    async complete(meetingId: string, workspaceId: string) {
      const { status, file } = await find(meetingId, workspaceId);
      if (status === 'failed') throw httpError(409, 'This upload was rejected');
      if (status !== 'uploading') return; // a repeated call is fine

      const object = { Bucket: bucket, Key: file.storageKey };
      // null means an earlier call already assembled the file; HeadObject below decides.
      const parts = file.uploadId ? await storedParts(file) : null;
      if (parts) {
        if (parts.length !== partCount(file.size)) throw httpError(409, 'Some parts are missing');
        await s3.send(
          new CompleteMultipartUploadCommand({
            ...object,
            UploadId: file.uploadId!,
            MultipartUpload: {
              Parts: parts.map(({ PartNumber, ETag }) => ({ PartNumber, ETag })),
            },
          }),
        );
      }

      const head = await s3.send(new HeadObjectCommand(object)).catch((error) => {
        if (named(error, 'NotFound')) throw httpError(409, 'The file has not been uploaded');
        throw error;
      });
      if (head.ContentLength !== file.size || head.ContentType !== file.mime) {
        await s3.send(new DeleteObjectCommand(object));
        await meetings.finishUpload(meetingId, workspaceId, 'failed');
        throw httpError(422, 'The uploaded file does not match what was announced');
      }
      // The announced type came from the file name; the first bytes say what the file is.
      const first = await s3.send(new GetObjectCommand({ ...object, Range: 'bytes=0-15' }));
      if (!looksLike(file.mime, await first.Body!.transformToByteArray())) {
        await s3.send(new DeleteObjectCommand(object));
        await meetings.finishUpload(meetingId, workspaceId, 'failed');
        throw httpError(422, 'The file is not the kind of recording its name says');
      }
      await queueProcessing({ meetingId, workspaceId });
      await meetings.finishUpload(meetingId, workspaceId, 'queued');
    },

    /**
     * Deletes everything stored for a meeting, then the meeting itself. Storage goes first: if
     * the database went first, a failure here would leave audio that nothing points to.
     */
    async remove(meetingId: string, workspaceId: string) {
      if (!(await meetings.exists(meetingId, workspaceId))) throw httpError(404, 'No such meeting');
      const upload = await meetings.findUpload(meetingId, workspaceId);
      if (upload?.file.uploadId) {
        await s3
          .send(
            new AbortMultipartUploadCommand({
              Bucket: bucket,
              Key: upload.file.storageKey,
              UploadId: upload.file.uploadId,
            }),
          )
          .catch((error) => {
            if (!named(error, 'NoSuchUpload')) throw error;
          });
      }
      const Prefix = `workspaces/${workspaceId}/meetings/${meetingId}/`;
      let token: string | undefined;
      do {
        const page = await s3.send(
          new ListObjectsV2Command({ Bucket: bucket, Prefix, ContinuationToken: token }),
        );
        if (page.Contents?.length) {
          await s3.send(
            new DeleteObjectsCommand({
              Bucket: bucket,
              Delete: { Objects: page.Contents.map(({ Key }) => ({ Key })), Quiet: true },
            }),
          );
        }
        token = page.NextContinuationToken;
      } while (token);
      await dropJobs(meetingId);
      await meetings.deleteMeeting(meetingId, workspaceId);
    },
  };
}

export type UploadService = ReturnType<typeof uploadService>;
