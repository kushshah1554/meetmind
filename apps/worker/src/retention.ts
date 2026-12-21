import { DeleteObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import {
  and,
  createDb,
  eq,
  inArray,
  isNotNull,
  mediaFiles,
  meetings,
  sql,
  workspaces,
} from '@meetmind/db';

const BATCH = 200;

/**
 * Deletes the recordings (raw upload, processed audio, chunks) of meetings older than their
 * workspace's retention setting. The transcript, summaries and search index stay. Storage goes
 * first, then the row: if the row went first, a failure would leave audio nothing points to.
 * Only finished meetings, so a recording is never taken from a stage that is reading it.
 */
export async function expireAudio(deps: {
  db: ReturnType<typeof createDb>;
  s3: S3Client;
  bucket: string;
}) {
  const { db, s3, bucket } = deps;
  const files = await db
    .select({ id: mediaFiles.id, storageKey: mediaFiles.storageKey })
    .from(mediaFiles)
    .innerJoin(meetings, eq(meetings.id, mediaFiles.meetingId))
    .innerJoin(workspaces, eq(workspaces.id, meetings.workspaceId))
    .where(
      and(
        isNotNull(workspaces.audioRetentionDays),
        inArray(meetings.status, ['ready', 'failed']),
        sql`${meetings.createdAt} < now() - make_interval(days => ${workspaces.audioRetentionDays})`,
      ),
    )
    .limit(BATCH);
  for (const file of files) {
    await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: file.storageKey }));
    await db.delete(mediaFiles).where(eq(mediaFiles.id, file.id));
  }
  return files.length;
}
