# Going live on AWS: step-by-step guide

Tested locally: the production containers, sign-up, upload, Whisper transcription, meeting deletion and the backup script. Not tested: anything on AWS, Vercel or DuckDNS itself.

This puts MeetMind on a public URL using a friend's AWS account on the 6-month **Free plan**, in **Ohio (`us-east-2`)**. Do the parts in order. Each ends with a check.

```
Browser ─► Vercel (web app) ── /api/* ──► Caddy (HTTPS) ─► api ─► Postgres, Redis, Ollama (embeddings)
   │                                      └──────── one EC2 server ────────┘  worker ─► Groq
   └── uploads and downloads go straight to S3 with short presigned links
```

Only AWS needs a card, and your friend's account already has one. Vercel, Groq, DuckDNS, GitHub and Brevo's free plan should not ask for one.

## Read this first: credits, not "free"

A Free plan account gets about $100 of credits, and up to $100 more for finishing AWS's onboarding tasks. Everything below is paid for from those credits. The plan ends after 6 months **or when the credits run out, whichever is first**; AWS then suspends the account.

So the size of the server decides how long you stay online:

| Server            | Memory | Who transcribes                | Rough cost a month (server + disk + IP) | $100 lasts     |
| ----------------- | ------ | ------------------------------ | --------------------------------------- | -------------- |
| `t4g.small` (Arm) | 2 GB   | Groq                           | about $18                               | about 5 months |
| `m7i-flex.large`  | 8 GB   | Whisper on the server, or Groq | about $75–95                            | about 5 weeks  |

These are estimates: check the price shown on the launch page. **Start with `t4g.small` and Groq transcription.** In a local test the whole stack without Whisper used about 0.9 GB, and Whisper `base` added about 0.4 GB. Move up only if it runs out of memory (Part 12).

With Groq transcription, both audio and transcripts are sent to Groq. Use demo recordings, or tell your users. See `docs/privacy.md`.

Keep a private note with these values. Never commit them:

```
SERVER_IP=
API_DOMAIN=            meetmind-api.duckdns.org   (pick your own name)
WEB_ORIGIN=            https://....vercel.app
S3_ACCESS_KEY_ID=      S3_SECRET_ACCESS_KEY=
GROQ_API_KEY=
SMTP_URL=
```

---

## Part 1: Your friend protects the account (friend does this)

1. Sign in as the root user. Turn on **MFA** for it (account menu → **Security credentials**).
2. **Billing and Cost Management** → **Credits**: write down the balance and the expiry date.
3. **Billing and Cost Management** → **Budgets** → create a monthly cost budget of $20 that emails both of you at 50%, 80% and 100%. A budget only warns; it does not stop anything. If the budget has an option to include or exclude credits, exclude them, or it will show $0 while credits are being used.
4. Stay on the **Free plan**. Do not click "Upgrade", and do not join an AWS Organization: both move the account to the Paid plan, where the card can be charged.
5. **IAM** → **Users** → **Create user** for you, with console access and a password you must change. Attach `AmazonEC2FullAccess` and `AmazonS3FullAccess`. Turn on MFA for it too.

Never share the root password, and never create access keys for the root user.

Check: you can sign in with your own IAM user, and the region at the top right says **Ohio**. Check the region again at the start of every part.

---

## Part 2: Storage (S3)

Bucket names are unique across all of AWS, so add something of your own. This guide uses `meetmind-files-XXXX` and `meetmind-backups-XXXX`.

1. **S3** → **Create bucket** → region **us-east-2**, name `meetmind-files-XXXX`. Keep **Block all public access** on; the app uses signed links. No dots in the name.
2. In that bucket → **Management** → **Create lifecycle rule**: apply to all objects, choose **Delete expired object delete markers or incomplete multipart uploads**, and delete incomplete uploads after **7 days**. Abandoned uploads otherwise cost money without being visible.
3. Create `meetmind-backups-XXXX` the same way, with a lifecycle rule that **expires current versions of objects after 7 days**.

Now the app's own key, which can touch those two buckets and nothing else. **Your friend does this step**, because your user cannot manage IAM:

1. **IAM** → **Users** → **Create user** `meetmind-app`, **without** console access.
2. Open it → **Add permissions** → **Create inline policy** → **JSON**, with your bucket names:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Action": ["s3:ListBucket"],
         "Resource": ["arn:aws:s3:::meetmind-files-XXXX", "arn:aws:s3:::meetmind-backups-XXXX"]
       },
       {
         "Effect": "Allow",
         "Action": [
           "s3:GetObject",
           "s3:PutObject",
           "s3:DeleteObject",
           "s3:AbortMultipartUpload",
           "s3:ListMultipartUploadParts"
         ],
         "Resource": "arn:aws:s3:::meetmind-files-XXXX/*"
       },
       {
         "Effect": "Allow",
         "Action": ["s3:GetObject", "s3:PutObject", "s3:AbortMultipartUpload"],
         "Resource": "arn:aws:s3:::meetmind-backups-XXXX/*"
       }
     ]
   }
   ```

   The app cannot delete backups, so a stolen key cannot destroy them quickly.

3. **Security credentials** → **Create access key** → "Application running outside AWS". Send the two values to you through a password manager, not chat.

Check: two buckets in us-east-2, and one key pair in your note.

---

## Part 3: The server (EC2)

1. **EC2** → **Launch instance**. Name: `meetmind`.
2. **Image**: Ubuntu Server 24.04 LTS. Architecture: **64-bit (Arm)** for `t4g.small`, **64-bit (x86)** for `m7i-flex.large`. Our images support both.
3. **Instance type**: `t4g.small`. It must carry the "Free tier eligible" label.
4. **Key pair** → create `meetmind`, type ED25519, `.pem`. It downloads once. Then on your laptop:

   ```sh
   mv ~/Downloads/meetmind.pem ~/.ssh/ && chmod 600 ~/.ssh/meetmind.pem
   ```

5. **Network settings** → create a security group that allows **SSH (22)**, **HTTP (80)** and **HTTPS (443)** from anywhere. Port 22 has to be open because GitHub deploys through it; only keys can log in. Do not open any other port.
6. **Storage**: 30 GB, `gp3`.
7. **Advanced details** → **Credit specification** (only on `t4g`): choose **Standard**. "Unlimited" can add cost.
8. Launch it.
9. **Elastic IPs** → **Allocate** → **Associate** it with the instance. Without it the address changes each time the server stops. This is your `SERVER_IP`.

Check: `ssh -i ~/.ssh/meetmind.pem ubuntu@SERVER_IP` gives you a prompt. Type `exit`.

---

## Part 4: A name for the server (DuckDNS)

HTTPS needs a domain name.

1. Sign in at duckdns.org, create a subdomain, and set its IP to `SERVER_IP`. The full name is your `API_DOMAIN`.
2. Check from your laptop: `dig +short API_DOMAIN` prints `SERVER_IP`.

---

## Part 5: Prepare the server

Make a second key that only GitHub will use, then run the setup script once per key. It creates a non-root user `meetmind`, a firewall, 4 GB of swap and Docker. From the repository on your laptop:

```sh
ssh-keygen -t ed25519 -f ~/.ssh/meetmind_deploy -N "" -C github-deploy

scp -i ~/.ssh/meetmind.pem scripts/server-setup.sh ~/.ssh/meetmind_deploy.pub ubuntu@SERVER_IP:
ssh -i ~/.ssh/meetmind.pem ubuntu@SERVER_IP
```

On the server:

```sh
sudo sh server-setup.sh "$(head -1 ~/.ssh/authorized_keys)"
sudo sh server-setup.sh "$(cat meetmind_deploy.pub)"
exit
```

Back on your laptop, copy the files the server needs:

```sh
ssh -i ~/.ssh/meetmind.pem meetmind@SERVER_IP 'mkdir -p ~/meetmind'
scp -i ~/.ssh/meetmind.pem -r docker-compose.prod.yml Caddyfile .env.production.example scripts meetmind@SERVER_IP:meetmind/
```

Automatic deploys update the images, **not** these files. If you change `docker-compose.prod.yml`, `Caddyfile` or `scripts/`, run that `scp` again.

Check: `ssh -i ~/.ssh/meetmind.pem meetmind@SERVER_IP 'docker ps && free -h'` prints an empty list and 4 GB of swap.

---

## Part 6: Build the images (GitHub)

1. Commit and push to `main`. In **Actions**, **CI** runs first, then **Deploy** builds three images. The first time is slow, because the Arm images are built under emulation.
2. The last job says `DEPLOY_HOST is not set`. That is expected for now.
3. Let the server download them: on your GitHub profile → **Packages** → each of `meetmind-api`, `meetmind-worker`, `meetmind-transcriber` → **Package settings** → **Change visibility** → **Public**. They contain code only, no secrets.
4. `git rev-parse HEAD` is the version to run. It must be the commit that Deploy built.

Check, on the server: `docker pull ghcr.io/kushshah1554/meetmind-api:THE_COMMIT` works.

---

## Part 7: The web app (Vercel)

1. vercel.com → **Add New** → **Project** → import the repository. **Root Directory**: `apps/web`. The build commands come from `vercel.json`.
2. **Environment variable**: `API_URL` = `https://API_DOMAIN`.
3. Deploy. The production address, such as `https://meetmind-xyz.vercel.app`, is your `WEB_ORIGIN`.
4. Back in S3 → `meetmind-files-XXXX` → **Permissions** → **CORS**, paste with your address:

   ```json
   [
     {
       "AllowedOrigins": ["https://meetmind-xyz.vercel.app"],
       "AllowedMethods": ["GET", "PUT", "HEAD"],
       "AllowedHeaders": ["*"],
       "ExposeHeaders": ["ETag"],
       "MaxAgeSeconds": 3600
     }
   ]
   ```

If you change `API_URL` later, redeploy: it is read when the app is built.

---

## Part 8: Groq and email

- **Groq**: console.groq.com → **API Keys** → create one.
- **Email** (for follow-up emails only): create a Brevo account, verify a sender address, and copy the SMTP login. `SMTP_URL` looks like `smtp://LOGIN:KEY@smtp-relay.brevo.com:587`. In LOGIN and KEY, write `@` as `%40`, `/` as `%2F` and `:` as `%3A`.
- To skip email for now use `SMTP_URL=smtp://127.0.0.1:1025`. It must not be empty, or the app will not start. Sending a follow-up email will then fail; the rest works.

---

## Part 9: Configure and start

```sh
ssh -i ~/.ssh/meetmind.pem meetmind@SERVER_IP
cd ~/meetmind
cp .env.production.example .env && chmod 600 .env
openssl rand -hex 24       # for POSTGRES_PASSWORD (hex: it goes inside a URL)
openssl rand -base64 48    # for BETTER_AUTH_SECRET
nano .env
```

| Variable                                   | Value                                                  |
| ------------------------------------------ | ------------------------------------------------------ |
| `API_DOMAIN`                               | your DuckDNS name, without `https://`                  |
| `POSTGRES_PASSWORD`, `BETTER_AUTH_SECRET`  | generated above                                        |
| `WEB_ORIGIN`                               | the Vercel address, with `https://`, no `/` at the end |
| `S3_ENDPOINT`                              | `https://s3.us-east-2.amazonaws.com`                   |
| `S3_REGION`                                | `us-east-2`                                            |
| `S3_BUCKET`                                | `meetmind-files-XXXX`                                  |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | the `meetmind-app` key                                 |
| `LLM_PROVIDER`                             | `groq`                                                 |
| `GROQ_API_KEY`                             | your key                                               |
| `TRANSCRIPTION_PROVIDER`                   | `groq` on `t4g.small`                                  |
| `COMPOSE_PROFILES`                         | empty on `t4g.small` (this leaves Whisper off)         |
| `SMTP_URL`, `MAIL_FROM`                    | from Part 8. Keep the quotes around `MAIL_FROM`        |
| `BACKUP_BUCKET`                            | `meetmind-backups-XXXX`                                |

Start it, using the commit from Part 6:

```sh
export IMAGE_TAG=THE_COMMIT
alias dc='docker compose -f docker-compose.prod.yml'
dc pull
dc run --rm api node node_modules/@meetmind/db/dist/migrate.js   # prints: migrations applied
dc up -d
dc exec ollama ollama pull nomic-embed-text                      # once; search needs it
```

`IMAGE_TAG` and `dc` last until you log out. Set both again in every new session.

Check:

```sh
dc ps                                 # all Up; api, postgres, redis and ollama healthy
curl -i https://API_DOMAIN/healthz    # from your laptop: 200
```

---

## Part 10: Test it like a stranger

1. In a private window open `WEB_ORIGIN` exactly, and sign up.
2. Upload a one-minute recording and wait for it to finish.
3. Open the meeting: transcript, summary, action items, and playing the audio.
4. Ask a question about it, and search for a word from it.
5. Delete the meeting. Its folder must disappear from the S3 bucket.
6. Look at `free -h` and `docker stats --no-stream` on the server while a meeting is processed.

When something fails: `dc logs --tail 100 api` (or `worker`, `caddy`).

---

## Part 11: Automatic deploys

GitHub → **Settings** → **Secrets and variables** → **Actions**:

| Secret               | Value                                              |
| -------------------- | -------------------------------------------------- |
| `DEPLOY_HOST`        | `SERVER_IP`                                        |
| `DEPLOY_USER`        | `meetmind`                                         |
| `DEPLOY_PATH`        | `/home/meetmind/meetmind`                          |
| `DEPLOY_SSH_KEY`     | all of `~/.ssh/meetmind_deploy` (the private file) |
| `DEPLOY_KNOWN_HOSTS` | the output of `ssh-keyscan -t ed25519 SERVER_IP`   |

Every merge to `main` now runs CI, builds, migrates and restarts. To roll back, on the server: `export IMAGE_TAG=AN_OLDER_COMMIT`, then `dc up -d`. This does not undo database migrations.

**Backups**, on the server:

```sh
./scripts/backup.sh       # prints: backed up meetmind-....sql.gz
crontab -e                # add the next line
0 3 * * * /home/meetmind/meetmind/scripts/backup.sh >> /home/meetmind/backup.log 2>&1
```

Test a restore once, into a scratch database:

```sh
set -a; . ./.env; set +a
dc exec -T postgres createdb -U meetmind scratch
docker run --rm -e AWS_ACCESS_KEY_ID="$S3_ACCESS_KEY_ID" -e AWS_SECRET_ACCESS_KEY="$S3_SECRET_ACCESS_KEY" \
  -e AWS_DEFAULT_REGION="$S3_REGION" amazon/aws-cli s3 cp "s3://$BACKUP_BUCKET/THE_FILE.sql.gz" - |
  gunzip | dc exec -T postgres psql -q -U meetmind -d scratch -v ON_ERROR_STOP=1
dc exec -T postgres psql -U meetmind -d scratch -c 'select count(*) from users'
dc exec -T postgres dropdb -U meetmind scratch
```

---

## Part 12: Saving credits, resizing and shutting down

- **Every week** look at **Billing** → **Credits**.
- **Pause**: EC2 → **Instance state** → **Stop**. The server stops costing money; the disk and the IP still cost a few dollars a month. **Start** brings everything back by itself, including the containers. Backups do not run while it is stopped.
- **Resize**: stop the server → **Actions** → **Instance settings** → **Change instance type** → start. This only works within one architecture: `t4g` to another Arm type. To go from `t4g` to `m7i-flex.large` (x86), launch a new server, repeat Parts 5 and 9, restore a backup into it, then move the Elastic IP.
- **Whisper on the server** (8 GB): set `TRANSCRIPTION_PROVIDER=local` and `COMPOSE_PROFILES=whisper`, then `dc up -d`.

**Shut down for good.** Put a reminder two weeks before the credits or the 6 months end. First run `./scripts/backup.sh` and download that file and any recordings you want: a suspended account locks you out of them. Then, in this order:

1. EC2 → **Terminate** the instance, and check under **Volumes** that its disk is gone.
2. **Elastic IPs** → disassociate and **release**. An unused one still costs money.
3. S3 → empty and delete both buckets.
4. Your friend deletes both IAM users.
5. A few days later, check that Billing shows no new usage.

---

## Troubleshooting

| What you see                                     | Fix                                                                                                                |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| You cannot launch the instance                   | Wrong region, or a type without the "Free tier eligible" label.                                                    |
| SSH times out                                    | The security group does not allow port 22, or the Elastic IP is not associated.                                    |
| No HTTPS certificate (`dc logs caddy`)           | DuckDNS does not point at the server, or 80/443 are closed. Fix it before retrying: Let's Encrypt limits attempts. |
| The api restarts again and again                 | `dc logs api` names the missing or invalid `.env` value.                                                           |
| 403 when signing in                              | You opened an address other than `WEB_ORIGIN`, such as a Vercel preview.                                           |
| `/api` calls fail with 502 or 500                | Test `https://API_DOMAIN/healthz`. If it works, `API_URL` on Vercel is wrong; fix it and redeploy.                 |
| Upload fails, console mentions CORS              | The CORS rule is missing or has another origin.                                                                    |
| Upload fails with 403 or `SignatureDoesNotMatch` | `S3_REGION`, the bucket name, the key, or the IAM policy is wrong.                                                 |
| Search fails, or the last stage fails            | Pull `nomic-embed-text` (Part 9).                                                                                  |
| Transcription or analysis fails with 429         | Groq's free limit. Wait, then retry.                                                                               |
| Containers killed, exit code 137                 | Out of memory. See Part 12.                                                                                        |
