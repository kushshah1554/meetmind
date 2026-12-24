# Going live: step-by-step guide

This takes MeetMind from your laptop to a public URL, using free services only. Follow the parts in order. Each part ends with a check, so you know it worked before you move on.

Nothing in this guide has been run on a real server by the author of the code, so expect to fix small things. The troubleshooting list at the end covers the likely ones.

## What you are building

```
Browser ─► Vercel (the web app) ── /api/* ──► Caddy (HTTPS) ─► api ─► Postgres, Redis, Ollama
   │                                                           worker ─► transcriber (Whisper), Groq
   └── uploads and downloads go straight to Cloudflare R2 (short presigned links)
```

| Piece                                                    | Where it runs                                | Free tier             |
| -------------------------------------------------------- | -------------------------------------------- | --------------------- |
| Web app                                                  | Vercel Hobby                                 | yes                   |
| API, worker, Whisper, Postgres, Redis, embeddings, Caddy | One Oracle Always Free Arm VM (2 CPU, 12 GB) | yes                   |
| Recordings and backups                                   | Cloudflare R2                                | 10 GB                 |
| Summaries, action items                                  | Groq (free API key)                          | rate limited          |
| Email                                                    | Any SMTP provider (Brevo, Resend, ...)       | small free quota      |
| Domain for the API                                       | DuckDNS subdomain                            | yes                   |
| Images and CI                                            | GitHub Actions and GHCR                      | free for public repos |

Only Caddy is open to the internet (ports 80 and 443). Postgres, Redis, Ollama and the transcriber cannot be reached from outside, and the queue dashboard (`/admin`) is blocked.

## The order of work

1. [Collect your accounts](#part-1-accounts-you-need)
2. [Cloudflare R2: storage and backups](#part-2-cloudflare-r2)
3. [Groq key and an email provider](#part-3-groq-and-email)
4. [The Oracle VM](#part-4-the-oracle-vm)
5. [A domain for the API (DuckDNS)](#part-5-a-domain-for-the-api)
6. [Prepare the server](#part-6-prepare-the-server)
7. [Build the images (GitHub)](#part-7-build-the-images)
8. [Deploy the web app (Vercel)](#part-8-the-web-app-on-vercel)
9. [Fill in the server's `.env` and start](#part-9-configure-and-start-the-server)
10. [Test it like a stranger would](#part-10-test-it)
11. [Turn on automatic deploys](#part-11-automatic-deploys)
12. [Backups](#part-12-backups)

Keep a text file open while you work. You will collect these values and use them in several places:

```
SERVER_IP=
API_DOMAIN=            (for example meetmind-api.duckdns.org)
WEB_ORIGIN=            (the Vercel URL, for example https://meetmind.vercel.app)
R2_ACCOUNT_ID=
R2_ACCESS_KEY_ID=
R2_SECRET_ACCESS_KEY=
GROQ_API_KEY=
SMTP_URL=
```

Never commit these. They only go into the server's `.env`, Vercel's settings and GitHub's secrets.

---

## Part 1: Accounts you need

Create these now, since some take a day to approve:

- **GitHub**: the repository already exists. It must be able to run Actions.
- **Oracle Cloud** (cloud.oracle.com): needs a credit or debit card for identity checks. Always Free resources are not charged. Choose your home region carefully, because it cannot be changed, and free Arm capacity differs by region.
- **Cloudflare** (cloudflare.com): R2 asks for a payment method but the free tier (10 GB, no egress fees) is enough.
- **Vercel** (vercel.com): sign in with GitHub.
- **Groq** (console.groq.com): free API key.
- **DuckDNS** (duckdns.org): sign in with GitHub or Google.
- **An SMTP provider**: Brevo and Resend both have free tiers. Used for the "follow-up email" feature.

If you are eligible, a free `.com.np` domain also works instead of DuckDNS. The steps below use DuckDNS.

---

## Part 2: Cloudflare R2

R2 stores uploaded recordings, and also holds your database backups.

1. In the Cloudflare dashboard open **R2 Object Storage**, and note your **Account ID** (shown on the R2 overview page).
2. **Create bucket** named `meetmind`. Keep it private.
3. **Create bucket** named `meetmind-backups`.
4. Open `meetmind-backups` → **Settings** → **Object lifecycle rules** → add a rule that deletes objects **7 days** after they are created, for all objects.
5. **Manage R2 API tokens** → **Create API token**. Permission: **Object Read & Write**. Limit it to the two buckets. Copy the **Access Key ID** and **Secret Access Key** now; the secret is shown once.
6. Your endpoint is `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`.
7. You will add the **CORS rule** on `meetmind` later, in [Part 8](#part-8-the-web-app-on-vercel), once you know your Vercel URL. Without it, uploads from the browser fail.

Check: you have an account id, an access key id, a secret, and two buckets.

---

## Part 3: Groq and email

**Groq**: console.groq.com → **API Keys** → create one. Save it as `GROQ_API_KEY`. Summaries and action items use Groq, so transcripts are sent to Groq (see `docs/privacy.md`). That is a trade-off of running free on a small server: a local LLM does not fit on the VM.

**Email**: create an account at your provider, verify a sender address (or a domain), and copy the SMTP details. Build `SMTP_URL` like this:

```
smtp://USERNAME:PASSWORD@smtp.provider.com:587
```

If the username or password contains characters such as `@`, `/` or `:`, URL-encode them (`@` becomes `%40`). Use port 587 (or `smtps://...:465`). The sender in `MAIL_FROM` must be an address the provider has verified, or it will reject mail.

If you skip email for now, the app works except for sending follow-up emails. `SMTP_URL` still has to hold a valid-looking URL, since the app checks it at startup.

---

## Part 4: The Oracle VM

1. In the Oracle console: **Compute** → **Instances** → **Create instance**.
2. **Image**: Canonical Ubuntu 24.04 (Arm/aarch64 version).
3. **Shape**: change shape → **Ampere** → `VM.Standard.A1.Flex` with **2 OCPUs and 12 GB** memory. (The free allowance is 4 OCPUs and 24 GB in total, so 2 and 12 leaves room.)
4. **Networking**: create a new VCN and subnet, and assign a **public IPv4 address**.
5. **SSH keys**: choose "Generate a key pair" and **download the private key** (or paste your own public key). Keep it safe: it is the only way in.
6. Create the instance. If you see **"Out of capacity"**, try again later, try another availability domain, or retry through the day. This is common for free Arm machines.
7. Copy the **Public IP** into your notes as `SERVER_IP`.
8. Open the firewall of the cloud network: **Networking** → your VCN → the subnet's **Security List** → **Add ingress rules**:
   - Source `0.0.0.0/0`, TCP, destination port `80`
   - Source `0.0.0.0/0`, TCP, destination port `443`

   (Port 22 is already open.)

9. Test the connection from your laptop (the default user on Oracle's Ubuntu image is `ubuntu`):

   ```sh
   chmod 600 ~/Downloads/ssh-key-*.key
   ssh -i ~/Downloads/ssh-key-*.key ubuntu@SERVER_IP
   ```

Check: you get a shell on the server. Type `exit` for now.

---

## Part 5: A domain for the API

Caddy needs a name to get a free HTTPS certificate for.

1. At duckdns.org create a subdomain, for example `meetmind-api`. Your `API_DOMAIN` is `meetmind-api.duckdns.org`.
2. Set its **current ip** to `SERVER_IP` and click update.
3. Check from your laptop (wait a minute if it is empty):

   ```sh
   dig +short meetmind-api.duckdns.org
   ```

   It must print `SERVER_IP`.

---

## Part 6: Prepare the server

This makes a safe server: a non-root user, SSH keys only, a firewall, 4 GB of swap and Docker.

You need **two SSH keys** from now on: your own (to log in) and a separate **deploy key** that only GitHub Actions uses. Make the deploy key on your laptop:

```sh
ssh-keygen -t ed25519 -f ~/meetmind_deploy -N "" -C "github-deploy"
```

This creates `~/meetmind_deploy` (private, goes to GitHub) and `~/meetmind_deploy.pub` (goes to the server).

Copy the setup script to the server and run it as root, once for each public key:

```sh
# from your laptop, inside the repository
scp -i ~/Downloads/ssh-key-*.key scripts/server-setup.sh ubuntu@SERVER_IP:~

ssh -i ~/Downloads/ssh-key-*.key ubuntu@SERVER_IP
# now on the server:
sudo sh server-setup.sh "$(cat ~/.ssh/authorized_keys | head -1)"   # your own login key
sudo sh server-setup.sh "PASTE THE CONTENTS OF ~/meetmind_deploy.pub HERE"
exit
```

Now check, from your laptop, that you can log in as the new user, and that root is refused:

```sh
ssh -i ~/Downloads/ssh-key-*.key meetmind@SERVER_IP    # works
ssh -i ~/Downloads/ssh-key-*.key root@SERVER_IP        # must be refused
```

On the server (as `meetmind`) confirm Docker works without `sudo`: `docker run --rm hello-world`. If it says permission denied, log out and in again so the new group applies.

Create the app folder and copy the deployment files into it (from your laptop, in the repository):

```sh
ssh -i ~/Downloads/ssh-key-*.key meetmind@SERVER_IP 'mkdir -p ~/meetmind'
scp -i ~/Downloads/ssh-key-*.key docker-compose.prod.yml Caddyfile .env.production.example meetmind@SERVER_IP:~/meetmind/
scp -i ~/Downloads/ssh-key-*.key -r scripts meetmind@SERVER_IP:~/meetmind/
```

`/home/meetmind/meetmind` is your `DEPLOY_PATH`.

If ports 80 or 443 do not answer later even though the security list is open, Oracle's Ubuntu image has its own iptables rule. On the server run `sudo iptables -L INPUT -n --line-numbers`. If a `REJECT` line sits above the `ACCEPT` lines, insert accepts for 80 and 443 above it: `sudo iptables -I INPUT 5 -p tcp --dport 80 -j ACCEPT` (and 443), then `sudo netfilter-persistent save`.

---

## Part 7: Build the images

The server never builds code. GitHub builds the images and pushes them to GHCR, tagged with the git commit.

1. Make sure the work is committed and pushed to `main` on GitHub. The **CI** workflow runs first; the **Deploy** workflow starts when CI passes.
2. In GitHub → **Actions**, wait for **CI** to go green, and then for **Deploy** (it builds `api`, `worker` and `transcriber` for amd64 and arm64; allow 20–40 minutes the first time).
3. At this point the **Deploy** job's last step prints a notice "DEPLOY_HOST is not set": that is expected. The images are pushed.
4. Note the full commit SHA you want to run (`git rev-parse HEAD`). It is your `IMAGE_TAG`.
5. Let the server download the images. Simplest: make the three packages public. On GitHub open your profile → **Packages** → each of `meetmind-api`, `meetmind-worker`, `meetmind-transcriber` → **Package settings** → **Change visibility** → Public. (The images contain no secrets, since `.env` is excluded from the build.)

   If you prefer private packages: create a classic personal access token with only `read:packages`, then on the server run `echo TOKEN | docker login ghcr.io -u YOUR_GITHUB_USERNAME --password-stdin`.

Check: `docker manifest inspect ghcr.io/kushshah1554/meetmind-api:<SHA>` works from the server.

---

## Part 8: The web app on Vercel

1. vercel.com → **Add New** → **Project** → import the GitHub repository.
2. **Root Directory**: `apps/web`. (Leave "include files outside the root directory" enabled, so the shared packages are available.) The install and build commands come from `apps/web/vercel.json`.
3. **Environment Variables**: add `API_URL` = `https://meetmind-api.duckdns.org` (your `API_DOMAIN`, with `https://`).
4. Deploy. If the first build fails because the API is not up yet, that is fine; the build only needs the variable to exist.
5. Note your production URL, for example `https://meetmind.vercel.app`. This is `WEB_ORIGIN`. People must open the app at exactly this address, because the API refuses browser requests from any other origin.
6. Go back to Cloudflare → R2 → `meetmind` → **Settings** → **CORS policy** and paste (with your URL):

   ```json
   [
     {
       "AllowedOrigins": ["https://meetmind.vercel.app"],
       "AllowedMethods": ["GET", "PUT", "HEAD"],
       "AllowedHeaders": ["*"],
       "ExposeHeaders": ["ETag"],
       "MaxAgeSeconds": 3600
     }
   ]
   ```

   `ETag` must be exposed, because the browser needs it to finish large uploads.

GitHub login (optional): in your GitHub OAuth app set the callback URL to `https://<WEB_ORIGIN host>/api/auth/callback/github` and put the client id and secret into the server's `.env` in the next part.

---

## Part 9: Configure and start the server

Log in as `meetmind` and create the real `.env`:

```sh
ssh -i ~/Downloads/ssh-key-*.key meetmind@SERVER_IP
cd ~/meetmind
cp .env.production.example .env
chmod 600 .env
nano .env
```

Fill in every value. Generate the two secrets on the server:

```sh
openssl rand -hex 24    # POSTGRES_PASSWORD
openssl rand -base64 48    # BETTER_AUTH_SECRET
```

Here is what the file needs, with the source of each value:

| Variable                                   | Value                                                               |
| ------------------------------------------ | ------------------------------------------------------------------- |
| `API_DOMAIN`                               | your DuckDNS name, without `https://`                               |
| `POSTGRES_PASSWORD`                        | generated above                                                     |
| `WEB_ORIGIN`                               | your Vercel URL with `https://` and no trailing slash               |
| `BETTER_AUTH_SECRET`                       | generated above (at least 32 characters)                            |
| `S3_ENDPOINT`                              | `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`                     |
| `S3_BUCKET`                                | `meetmind`                                                          |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | from the R2 token                                                   |
| `LLM_PROVIDER`                             | `groq`                                                              |
| `GROQ_API_KEY`                             | from Groq                                                           |
| `TRANSCRIPTION_PROVIDER`                   | `local` (Whisper on the VM) or `groq` (faster, audio leaves the VM) |
| `WHISPER_MODEL`                            | `base` (faster) or `small` (better, slower)                         |
| `SMTP_URL`, `MAIL_FROM`                    | from your email provider                                            |
| `BACKUP_BUCKET`                            | `meetmind-backups`                                                  |
| `ADMIN_USER_IDS`                           | leave empty until you have signed up (Part 10)                      |

`OLLAMA_URL`, `REDIS_URL`, `DATABASE_URL` and `TRANSCRIBER_URL` are set by the compose file. Do not add them.

Optional: `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` for GitHub login.

Now start everything with the image tag from Part 7:

```sh
export IMAGE_TAG=<the full commit SHA>
docker compose -f docker-compose.prod.yml pull
docker compose -f docker-compose.prod.yml up -d postgres redis
docker compose -f docker-compose.prod.yml run --rm api node node_modules/@meetmind/db/dist/migrate.js
docker compose -f docker-compose.prod.yml up -d
```

The migration line must print `migrations applied`. Then download the embedding model once (search and Q&A need it):

```sh
docker compose -f docker-compose.prod.yml exec ollama ollama pull nomic-embed-text
```

Check:

```sh
docker compose -f docker-compose.prod.yml ps                 # everything Up, api and others healthy
docker compose -f docker-compose.prod.yml logs caddy | tail  # "certificate obtained successfully"
curl https://meetmind-api.duckdns.org/healthz                # from your laptop: should return HTTP 200
```

If the certificate fails, DNS (Part 5) or ports 80/443 (Part 4 and the iptables note in Part 6) are the cause. Let's Encrypt allows only a few attempts per hour, so fix the cause before restarting Caddy over and over.

---

## Part 10: Test it

Do this like a stranger:

1. Open the Vercel URL in a private window and **sign up** with a new email.
2. **Upload** a short recording (a minute or two). Watch the stages move: upload → media → transcription → analysis → embedding.
3. When it is ready, open the meeting. Check the transcript, summary, action items, and that clicking a moment plays the audio.
4. Open **Ask** and ask a question about the meeting. It should answer with citations.
5. Try the follow-up email if you set up SMTP.

**Make yourself the admin (optional):** open `https://<WEB_ORIGIN>/api/me`, copy your user `id`, put it in `ADMIN_USER_IDS` in the server's `.env`, and run `docker compose -f docker-compose.prod.yml up -d api` to restart the API. The queue dashboard (`/admin`) is blocked by Caddy on the public address, so it is not usable in production; use the container logs instead.

Done when: a stranger can sign up on the public URL and process a meeting.

If something fails, read the logs of the service involved:

```sh
docker compose -f docker-compose.prod.yml logs --tail 100 api
docker compose -f docker-compose.prod.yml logs --tail 100 worker
docker compose -f docker-compose.prod.yml logs --tail 100 transcriber
```

---

## Part 11: Automatic deploys

From now on, merging to `main` can deploy by itself.

1. In GitHub → **Settings** → **Environments** → **New environment** called `production` (you can add yourself as a required reviewer if you want a manual approval before each deploy).
2. Add these secrets (repository secrets, or secrets of the `production` environment):

   | Secret               | Value                                                       |
   | -------------------- | ----------------------------------------------------------- |
   | `DEPLOY_HOST`        | `SERVER_IP`                                                 |
   | `DEPLOY_USER`        | `meetmind`                                                  |
   | `DEPLOY_SSH_KEY`     | the whole contents of `~/meetmind_deploy` (the private key) |
   | `DEPLOY_PATH`        | `/home/meetmind/meetmind`                                   |
   | `DEPLOY_KNOWN_HOSTS` | the output of `ssh-keyscan -t ed25519 SERVER_IP`            |

3. Merge a small change to `main`. Watch **Actions**: CI → Deploy. The last job pulls the new images, migrates the database, then restarts the services.
4. Reload the site to confirm.

The README badge shows whether CI is passing.

**Roll back** to an older version (every image is tagged with its commit):

```sh
ssh meetmind@SERVER_IP
cd ~/meetmind
export IMAGE_TAG=<an older commit sha>
docker compose -f docker-compose.prod.yml up -d
```

Database migrations only go forward. To undo a schema change, write a new migration. Keep each release compatible with the previous one's code (add columns first, remove them in a later release).

---

## Part 12: Backups

The script streams a compressed database dump to the `meetmind-backups` bucket. R2 deletes old ones after 7 days (the rule from Part 2).

Run it once by hand to check:

```sh
cd ~/meetmind
./scripts/backup.sh
```

It must print `backed up meetmind-<time>.sql.gz`, and the file must appear in the bucket. Then schedule it every night at 03:00:

```sh
crontab -e
# add this line:
0 3 * * * /home/meetmind/meetmind/scripts/backup.sh >> /home/meetmind/backup.log 2>&1
```

**Test a restore once**, so you know the backups work. On the server, make a scratch database, download a backup, load it and count tables (you need the AWS CLI, or run it in a container):

```sh
cd ~/meetmind
set -a; . ./.env; set +a; export IMAGE_TAG=unused
docker compose -f docker-compose.prod.yml exec -T postgres createdb -U meetmind scratch
docker run --rm \
  -e AWS_ACCESS_KEY_ID="$S3_ACCESS_KEY_ID" -e AWS_SECRET_ACCESS_KEY="$S3_SECRET_ACCESS_KEY" \
  -e AWS_REQUEST_CHECKSUM_CALCULATION=when_required -e AWS_RESPONSE_CHECKSUM_VALIDATION=when_required \
  amazon/aws-cli s3 cp "s3://$BACKUP_BUCKET/<file>.sql.gz" - --endpoint-url "$S3_ENDPOINT" |
  gunzip |
  docker compose -f docker-compose.prod.yml exec -T postgres psql -U meetmind -d scratch -v ON_ERROR_STOP=1 -q
docker compose -f docker-compose.prod.yml exec -T postgres psql -U meetmind -d scratch -c '\dt'
docker compose -f docker-compose.prod.yml exec -T postgres dropdb -U meetmind scratch
```

You should see the app's tables. Remember: the backups hold the database only. Recordings live in R2 and are not backed up by this script.

---

## Troubleshooting

| Symptom                                            | Likely cause and fix                                                                                                      |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Site loads but every `/api/...` call is 500 or 502 | `API_URL` on Vercel is wrong or the API is down. Check `curl https://API_DOMAIN/healthz`, then the api logs.              |
| Sign-in works, then you are logged out or get 403  | You opened the app at a different address than `WEB_ORIGIN` (including `www.` or a preview URL). Use the exact one.       |
| `column ... does not exist` in the api log         | A migration was not run. Run the migrate command from Part 9.                                                             |
| Upload fails in the browser at the first byte      | The R2 CORS rule is missing or has the wrong origin.                                                                      |
| Upload finishes but the meeting says failed        | The file is not really the type its name says (checked by its first bytes), or it is too long. Read the worker log.       |
| Caddy cannot get a certificate                     | DNS does not point at the VM, or ports 80/443 are closed in the security list or in iptables (Part 6).                    |
| `Out of capacity` when creating the VM             | Retry later or try another availability domain.                                                                           |
| Transcription never finishes                       | Whisper on 2 CPUs is slow; try `WHISPER_MODEL=base`, or `TRANSCRIPTION_PROVIDER=groq`. Check `transcriber` logs.          |
| Analysis fails with 429                            | Groq's free rate limit. Retry later; long meetings use many calls.                                                        |
| Search or Ask returns errors                       | The embedding model was not pulled: run the `ollama pull nomic-embed-text` command from Part 9.                           |
| Deploy job fails at the SSH step                   | Check the five secrets, that the deploy public key is in `/home/meetmind/.ssh/authorized_keys`, and `DEPLOY_KNOWN_HOSTS`. |
| `pull access denied` on the server                 | The packages are private and the server is not logged in to ghcr.io (Part 7, step 5).                                     |
| Out-of-memory kills                                | Check `free -h` (swap should show 4 GB). Use `WHISPER_MODEL=base`.                                                        |

## Things to know

- **Free-tier limits are real.** R2 gives 10 GB; Groq limits requests per minute and per day; the VM has 2 CPUs. A few people processing a few meetings a day is fine; a crowd is not.
- **Privacy.** With these settings, transcripts go to Groq. Audio stays in your R2 bucket and (with `TRANSCRIPTION_PROVIDER=local`) on your VM. See `docs/privacy.md`. Workspace owners can set recordings to be deleted after N days in Settings.
- **Security.** Keep `.env` out of git (mode 600 on the server), keep Postgres and Redis unpublished, and keep the deploy key limited to this server. `SECURITY.md` explains how to report problems.
- **Costs.** All parts are free tiers, but Oracle and Cloudflare ask for a card. Check each service's current free limits before you rely on them.
- **Updates.** Dependabot opens pull requests for dependency updates weekly. Merging one deploys it.
- **Monitoring.** There is none yet beyond logs. Day 38's Prometheus, Grafana and Jaeger run only on your laptop. A free uptime check (UptimeRobot, pointing at `/healthz`) is a cheap first alert.
