#!/bin/bash
# Nightly Postgres dump to S3 or R2, streamed so nothing is written to the VM's disk.
# Cron (as the deploy user): 0 3 * * * /home/meetmind/meetmind/scripts/backup.sh >> backup.log 2>&1
# Seven-day retention is a lifecycle rule on the backup bucket, not code.
# pipefail: without it a failed pg_dump would upload an empty file and report success.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a
. ./.env
set +a
export IMAGE_TAG="${IMAGE_TAG:-unused}"
key="meetmind-$(date -u +%Y%m%dT%H%M%SZ).sql.gz"
docker compose -f docker-compose.prod.yml exec -T postgres pg_dump -U meetmind --no-owner meetmind |
  gzip |
  docker run --rm -i \
    -e AWS_ACCESS_KEY_ID="$S3_ACCESS_KEY_ID" -e AWS_SECRET_ACCESS_KEY="$S3_SECRET_ACCESS_KEY" \
    -e AWS_DEFAULT_REGION="${S3_REGION:-us-east-1}" \
    -e AWS_REQUEST_CHECKSUM_CALCULATION=when_required -e AWS_RESPONSE_CHECKSUM_VALIDATION=when_required \
    amazon/aws-cli s3 cp - "s3://$BACKUP_BUCKET/$key" --endpoint-url "$S3_ENDPOINT"
echo "backed up $key"
