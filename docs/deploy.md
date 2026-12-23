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

# Putting it online for free (Day 41)

```
browser ─► Vercel (web) ──/api/* rewrite──► Caddy ─► api ─► postgres, redis, ollama (embeddings)
   │                                                  worker ─► transcriber (Whisper), Groq
   └── uploads and downloads go straight to Cloudflare R2 with short presigned URLs
```

Only Caddy (ports 80 and 443) is reachable from the internet. Postgres, Redis, Ollama and the transcriber have no published ports. Bull Board (`/admin`) is answered with 404 by Caddy.

## 1. The VM

1. Create an Oracle Always Free Arm VM (Ubuntu, 2 OCPU, 12 GB). In its network's security list allow ingress on TCP 80 and 443 (22 is open already).
2. Copy `scripts/server-setup.sh` over and run it once as root with your public key: it creates the `meetmind` user, turns off root and password SSH, adds 4 GB swap, installs Docker and enables the firewall for 22, 80 and 443.
3. Log in as `meetmind`, `mkdir ~/meetmind`, and copy `docker-compose.prod.yml`, `Caddyfile` and `scripts/` into it. (`DEPLOY_PATH` is this folder.)
4. `cp .env.production.example .env && chmod 600 .env`, then fill it in (below).

## 2. Free services

- **Domain:** a DuckDNS subdomain pointing at the VM's public IP; its name is `API_DOMAIN`. Caddy gets the certificate by itself once DNS resolves.
- **Cloudflare R2:** create the bucket (`meetmind`) and an API token limited to it. Add a CORS rule on the bucket that allows `PUT`, `GET` and `HEAD` from your Vercel URL, with `ETag` exposed (the browser uploads straight to R2).
- **Backups bucket:** a second bucket, `meetmind-backups`, with a lifecycle rule that deletes objects after 7 days.
- **LLM:** a Groq API key (`LLM_PROVIDER=groq`). Transcripts leave the VM; see `docs/privacy.md`.
- **Email:** any SMTP provider's free tier. `MAIL_FROM` must be an address it has verified.
- **Vercel:** import the repo, Root Directory `apps/web` (`vercel.json` there sets the install and build commands), environment variable `API_URL=https://<API_DOMAIN>`. Its URL is `WEB_ORIGIN` in the server's `.env`. Open the app at exactly that URL.

## 3. First start

On your laptop, add the five secrets from the table above (`DEPLOY_*`) and merge to `main`: the images are built and the server pulls them. The first time, pull the embedding model by hand:

```sh
docker compose -f docker-compose.prod.yml exec ollama ollama pull nomic-embed-text
```

and create the R2 bucket CORS rule before you try an upload.

## 4. Backups

```sh
crontab -e   # 0 3 * * * /home/meetmind/meetmind/scripts/backup.sh >> /home/meetmind/backup.log 2>&1
```

Restore into a scratch database (this exact dump and restore was tested against a local Postgres):

```sh
aws s3 cp s3://meetmind-backups/<file>.sql.gz - --endpoint-url <S3_ENDPOINT> | gunzip |
  docker compose -f docker-compose.prod.yml exec -T postgres psql -U meetmind -d <scratch db> -v ON_ERROR_STOP=1
```

## Not done or not checked

- Nothing here has run on a real VM, Vercel, R2 or Caddy: I could check the compose file, the scripts' syntax, the web build, the dump and restore, and the migration, not the cloud side.
- Behind Vercel every visitor reaches the API from Vercel's address, so the per-IP rate limit on sign-in is shared. The per-user limits are not affected.
- The transcriber image on 2 CPUs is slow: a one-hour meeting can take about as long as it lasts.
- Oracle's Ubuntu images ship their own iptables rules; if 80 or 443 do not answer after the security list is open, check `sudo iptables -L INPUT -n --line-numbers` for a REJECT rule above ACCEPT.
