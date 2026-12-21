# CI/CD

**Every pull request and push to `main`** runs `.github/workflows/ci.yml`: install (cached), build, lint, typecheck, unit and integration tests (Testcontainers start real Postgres, Redis and storage), the Playwright end-to-end journey, `pnpm audit` and a secret scan.

**After CI passes on `main`**, `.github/workflows/deploy.yml`:

1. builds `linux/amd64` and `linux/arm64` images (`api`, `worker`, `transcriber`) on GitHub's runners, never on the server,
2. pushes them to `ghcr.io/<owner>/meetmind-<name>` tagged with the git SHA and `latest`,
3. over SSH: `docker compose pull`, runs the database migrations, then `docker compose up -d`.

The web app is not an image: it is deployed to Vercel (Day 41).

## One-time setup (Day 41 creates the server)

Repository secrets, under an Environment called `production`:

| Secret               | Value                                                             |
| -------------------- | ----------------------------------------------------------------- |
| `DEPLOY_HOST`        | server address; leave it unset and nothing is deployed            |
| `DEPLOY_USER`        | the non-root user                                                 |
| `DEPLOY_SSH_KEY`     | a private key that only this user accepts                         |
| `DEPLOY_PATH`        | folder on the server holding `docker-compose.prod.yml` and `.env` |
| `DEPLOY_KNOWN_HOSTS` | output of `ssh-keyscan <host>`                                    |

`docker-compose.prod.yml` must use `image: ghcr.io/<owner>/meetmind-api:${IMAGE_TAG}` (and the same for `worker`, `transcriber`). The server needs `docker login ghcr.io` once if the packages are private.

## Rollback

```sh
IMAGE_TAG=<an older sha> docker compose -f docker-compose.prod.yml up -d
```

Migrations only move forward; write a new migration to undo a schema change.

## Limits

- The deploy workflow has not run: there is no server yet, so it only pushes images until the secrets exist.
- A migration runs before the new code starts, so a migration must keep the old code working (add columns, do not rename them in the same release).
- arm64 is built under emulation and is slow.
