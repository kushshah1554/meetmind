import { HeadBucketCommand, type S3Client } from '@aws-sdk/client-s3';
import type { createDb } from '@meetmind/db';
import type { Redis } from 'ioredis';

export interface Clients {
  db: ReturnType<typeof createDb>;
  redis: Redis;
  s3: S3Client;
  bucket: string;
}

export const healthRepository = ({ db, redis, s3, bucket }: Clients) => ({
  database: () => db.$client.query('select 1'),
  redis: () => redis.ping(),
  storage: () => s3.send(new HeadBucketCommand({ Bucket: bucket })),
});

export type HealthRepository = ReturnType<typeof healthRepository>;
