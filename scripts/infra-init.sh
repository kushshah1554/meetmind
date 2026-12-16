#!/bin/sh
# One-time setup: create the bucket, pull the models. Safe to re-run.
set -eu
cd "$(dirname "$0")/.."
set -a
. ./.env
set +a

docker compose up -d --wait

has_bucket() {
  echo "s3.bucket.list" | docker compose exec -T seaweedfs weed shell 2>/dev/null |
    awk '{print $1}' | grep -qx "$S3_BUCKET"
}
has_bucket || echo "s3.bucket.create -name $S3_BUCKET" | docker compose exec -T seaweedfs weed shell
# weed shell exits 0 even when a command fails, so check the result.
has_bucket || { echo "bucket '$S3_BUCKET' was not created" >&2; exit 1; }

for model in $OLLAMA_MODELS; do
  docker compose exec -T ollama ollama pull "$model"
done
