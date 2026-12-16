# MeetMind: AI Meeting Intelligence Platform — 45-Day Build Roadmap

_Dec 8, 2026 · Chahana Shah_

---

## Why this project stands out

Most student AI projects are a chat box wrapped around one API call. Recruiters have seen hundreds. MeetMind stands out only if you can prove four things a tutorial clone cannot: it handles long, slow work reliably; its AI output is measured, not just shown; it runs at zero cost on infrastructure you control; and someone else can run it with one command.

The plan below takes about 45 working days at 3 to 4 hours a day (roughly 7 weeks). If you have more time per day, compress it; do not skip the testing, eval and deployment weeks, because those are what separate you from other candidates.

### What makes it production-level, not a demo

| Tutorial clone                                                  | MeetMind (what you will build)                                                                                 |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Transcribes inside the HTTP request, times out on a 1-hour file | Upload goes straight to object storage; a background job queue does the work with retries and progress updates |
| Sends the whole transcript to the LLM in one prompt             | Chunks long transcripts (map-reduce), validates JSON output against a schema, retries on bad output            |
| "Chat with your PDF" with no sources                            | Answers cite the exact meeting, speaker and timestamp; clicking a citation plays the audio from that second    |
| Vector search only                                              | Hybrid search: Postgres full-text + pgvector embeddings, merged with Reciprocal Rank Fusion                    |
| "It looks good to me"                                           | An evaluation set with real numbers: word error rate, action-item precision/recall, retrieval hit rate         |
| Runs only on the author's laptop                                | `docker compose up` starts everything; CI runs tests on every push; deployed on a free server with HTTPS       |
| No logs                                                         | Structured logs, metrics dashboard, job failure alerts, health checks                                          |

> **The one-line pitch for your CV:** an open-source, self-hostable meeting intelligence platform that turns recordings into searchable transcripts, summaries, decisions and action items, with a measured AI pipeline and zero running cost.

---

## Tech stack (all free)

You keep Next.js and Node. For the backend framework and database, use **Fastify + TypeScript** on Node, **PostgreSQL with pgvector**, and **Redis with BullMQ**. Audio work goes in one small **Python** service, because the best open-source speech models are Python-first. Running two languages that talk over clear contracts is itself a strong CV point.

| Layer             | Choice                                                                                                                         | Why this, not something else                                                                                                                            |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Monorepo          | pnpm workspaces + Turborepo                                                                                                    | One repo for web, API, worker and shared types; recruiters see the whole system in one place                                                            |
| Language          | TypeScript everywhere (strict mode); Python 3.12 for audio                                                                     | Shared Zod schemas mean the frontend and backend can never disagree about data shapes                                                                   |
| Frontend          | Next.js (App Router) + Tailwind CSS + shadcn/ui + TanStack Query                                                               | Fast to build a clean UI; TanStack Query handles caching and polling job status                                                                         |
| Backend API       | Node + Fastify + Zod + fastify-type-provider-zod                                                                               | Faster and lighter than Express, built-in schema validation, auto-generated OpenAPI docs                                                                |
| Database          | PostgreSQL 16+                                                                                                                 | One database for users, meetings, transcripts, full-text search and vectors                                                                             |
| ORM / migrations  | Drizzle ORM + drizzle-kit                                                                                                      | SQL-first, typed, supports pgvector columns; migrations are files you commit                                                                            |
| Vector search     | pgvector (HNSW index)                                                                                                          | No separate vector database to run or pay for; joins with your normal tables                                                                            |
| Keyword search    | Postgres full-text search (`tsvector` + GIN index)                                                                             | Combined with pgvector for hybrid search                                                                                                                |
| Job queue         | Redis + BullMQ                                                                                                                 | Retries, backoff, job progress, concurrency limits, dead-letter handling, a dashboard (Bull Board)                                                      |
| Object storage    | SeaweedFS in Docker for local dev; Cloudflare R2 in production                                                                 | Both speak the S3 API, so the same code works in both. Do not use MinIO: its community edition was archived in February 2026 and gets no security fixes |
| Audio processing  | ffmpeg                                                                                                                         | Converts any upload to 16 kHz mono, reads duration, splits long files into chunks                                                                       |
| Speech-to-text    | faster-whisper (local, free, CPU or GPU) with Groq Whisper as an optional fast provider                                        | faster-whisper is unlimited and private; Groq's free tier is much faster but capped (see below)                                                         |
| Speaker labels    | pyannote.audio 4 with the speaker-diarization-community-1 model                                                                | Open model (CC-BY-4.0) that answers "who said what"; needs a free Hugging Face token                                                                    |
| Inference service | Python FastAPI, stateless                                                                                                      | Takes an audio file key, returns segments. It holds no state; Node owns every job and database write                                                    |
| LLM               | Ollama running Qwen3 or Llama 3.1 8B locally; Groq or Gemini free tier as optional providers                                   | Behind one `LLMProvider` interface, so you can switch with an environment variable                                                                      |
| Embeddings        | nomic-embed-text via Ollama (768 dimensions, 8,192-token input)                                                                | Small (about 274 MB), runs on CPU. For Nepali or Hindi meetings, use bge-m3 or qwen3-embedding:0.6b instead                                             |
| Auth              | BetterAuth (email + password, GitHub OAuth) with sessions stored in Postgres                                                   | Open-source, no third-party auth bill                                                                                                                   |
| Realtime progress | Server-Sent Events (SSE)                                                                                                       | Simpler than WebSockets for one-way "job is 60% done" updates                                                                                           |
| Email drafts      | Generated by the LLM; sent through Mailpit in dev, or as a `mailto:` / copy button                                             | No paid email service needed                                                                                                                            |
| Testing           | Vitest (unit), Supertest (API), Testcontainers (real Postgres/Redis in tests), Playwright (end-to-end), pytest (Python)        | Shows you test against real infrastructure, not mocks                                                                                                   |
| Observability     | Pino logs, OpenTelemetry traces, Prometheus + Grafana, Sentry free tier optional                                               | You can show a dashboard of job durations and failure rates                                                                                             |
| Containers        | Docker + Docker Compose                                                                                                        | `docker compose up` starts all services                                                                                                                 |
| CI/CD             | GitHub Actions + GitHub Container Registry                                                                                     | Free for public repositories                                                                                                                            |
| Hosting           | Frontend on Vercel Hobby; API, worker, Postgres and Redis on an Oracle Cloud Always Free Arm VM behind Caddy (automatic HTTPS) | Zero cost; full control                                                                                                                                 |

### Free-tier limits to design around

- **Groq Whisper (free):** 20 requests per minute, 2,000 per day, 7,200 audio-seconds per hour and 28,800 per day, with a 25 MB file limit. That is about 8 hours of audio a day, so you must compress and chunk files and handle 429 rate-limit errors with retries.
- **Oracle Always Free Arm VM:** the allowance was cut on 15 June 2026 from 4 CPUs and 24 GB RAM to **2 CPUs and 12 GB RAM**. That is enough for the API, worker, Postgres, Redis and a small Whisper model, but not for a large local LLM. In production, use Groq or Gemini's free tier for the LLM and keep Ollama for local development.
- **Cloudflare R2:** 10 GB of storage per month free, 1 million write and 10 million read operations, and no download (egress) fees. Delete processed audio after 30 days, or keep only the compressed version.
- **Gemini free tier:** Google may use free-tier prompts to improve its products. Use it only with demo meetings, never real confidential recordings, and say so in your README.

If Oracle signup fails (it often rejects cards or runs out of Arm capacity), fall back to running the backend on your own laptop and exposing it with a free Cloudflare Tunnel for demos.

---

## Architecture

The API never touches audio bytes and never waits for AI work. It records metadata and enqueues jobs, and a separate worker runs every slow step, so a one-hour recording cannot time out a request or block other users.

**Uploads skip the API; background workers do the slow work**

```mermaid
flowchart LR
    WEB["<b>Next.js web app</b><br/>Upload, transcripts, search<br/>Live progress via SSE<br/>Hosted on Vercel Hobby"]
    API["<b>Fastify API (Node)</b><br/>Auth, presigned URLs<br/>Hybrid search, RAG answers<br/>Enqueues jobs, streams SSE"]
    S3["<b>Object storage (S3 API)</b><br/>SeaweedFS dev, R2 prod<br/>Raw upload, 16 kHz audio<br/>Audio chunks for Whisper"]
    PG["<b>PostgreSQL + pgvector</b><br/>Users, workspaces, meetings<br/>Transcript segments<br/>Summaries, actions, decisions<br/>Full-text index (tsvector)<br/>Vector index (HNSW)<br/><i>Read by the API, written by the API and the worker</i>"]
    REDIS["<b>Redis + BullMQ</b><br/>Queues: media, transcribe, analyze, embed<br/>Retries, backoff, progress"]
    WORKER["<b>Node worker</b><br/>Runs each pipeline stage<br/>ffmpeg: convert, chunk<br/>Idempotent, resumable"]
    LLM["<b>LLM + embeddings</b><br/>Ollama locally; Groq or<br/>Gemini free tier in prod<br/>nomic-embed-text vectors"]
    PY["<b>Python transcriber</b><br/>FastAPI, stateless<br/>faster-whisper or Groq<br/>pyannote speaker labels"]

    WEB -->|"1 · browser uploads straight to storage (presigned URL)"| S3
    WEB --> API
    API --> PG
    API -->|"2 · enqueue job"| REDIS
    REDIS -->|3| WORKER
    S3 -->|read audio| WORKER
    WORKER -->|"4 · transcribe"| PY
    WORKER -->|"5 · summarize, extract, embed, save"| LLM
    WORKER -->|5| PG
```

_MeetMind architecture · 8 services, 5 pipeline steps_

Read it by the numbers: the browser uploads directly to storage (1), the API enqueues a job (2), the worker picks it up (3), sends audio chunks to the Python service (4), then calls the LLM and saves every result to Postgres (5). Search and Q&A run in the API, reading Postgres and calling the same LLM layer.

---

## Rules for the whole project

These rules matter more than any single feature. Interviewers look at your commit history, your README and how you handled failure, not just the UI.

### Do

- **Commit every day** with clear messages (`feat(worker): retry transcription on 429`). Use Conventional Commits. A steady 45-day history beats one giant "initial commit".
- **Work in small pull requests**, even alone. Open a PR, let CI run, then merge. It shows you know team workflow.
- **Keep one `.env.example`** listing every variable, and validate env vars at startup with Zod so the app fails fast with a clear message.
- **Write a short decision record** (`docs/adr/001-why-pgvector.md`) each time you pick a tool. Five of these are gold in interviews.
- **Make every job idempotent:** running the same job twice must not create duplicate transcripts or action items. Use the meeting ID plus a stage name as the key.
- **Store intermediate results** (raw transcript, chunks, LLM outputs) so a failed step can resume without redoing transcription.
- **Keep prompts in versioned files** (`prompts/summary.v2.md`) and record which prompt version produced each summary.
- **Collect 10 to 15 real test meetings early** (your own calls with consent, public meeting recordings, the AMI Meeting Corpus). Everything is tested against them.
- **Show progress:** every long operation reports a stage and a percentage to the UI.
- **Put the user in control:** action items and decisions must be editable, because the AI will sometimes be wrong.

### Don't

- **Don't transcribe inside an HTTP request.** A one-hour file takes minutes; requests time out and you lose the work. Always enqueue a job.
- **Don't upload large files through your API server.** The browser uploads straight to storage with a presigned URL; the API only records metadata.
- **Don't send a whole long transcript in one LLM call.** Small local models lose detail and context windows overflow. Chunk, then combine (map-reduce).
- **Don't trust LLM output.** Validate every response against a Zod schema; on failure, retry once with the error message, then mark the step as failed.
- **Don't add a separate vector database** (Pinecone, Qdrant, Weaviate) unless you can explain why pgvector is not enough. Extra infrastructure without a reason looks like tutorial copying.
- **Don't use LangChain for everything.** Write the RAG pipeline yourself (about 200 lines). You will be able to explain every step in an interview, and that is the point.
- **Don't build features outside the list** (live meeting bots, Zoom integration, mobile app, payments) until the core is deployed and tested. Put them in a "Future work" section instead.
- **Don't commit secrets, model files or audio.** Add them to `.gitignore` on day 1; run gitleaks in CI.
- **Don't skip auth checks on any query.** Every database query for meetings must filter by the user's workspace. A data leak between users is the most serious bug you can ship.
- **Don't polish the UI before the pipeline works end to end.** Ugly but complete beats beautiful but half-built.
- **Don't upload real people's meetings to a free cloud API without their consent.** Use local models for anything private.

---

## Week 1 (Days 1–7): Foundations

By the end of week 1, one command starts every service, a user can sign up and log in, and the database schema is in place. No AI yet; that is on purpose.

### Day 1: Plan the product and collect test data

- Create the GitHub repo `meetmind` (public, MIT licence). Write a one-page `docs/PRD.md`: the problem, the target user (small teams, student groups), the 8 features, and non-goals (no live meeting bots, no billing, no mobile app).
- Sketch the architecture and data model on paper or Excalidraw (free). Commit the image to `docs/`.
- Collect 10 to 15 test recordings: 3 short (2 to 5 min), 5 medium (20 to 40 min), 2 long (60+ min), 1 non-English, 1 noisy. Use your own calls (with consent) and samples from the AMI Meeting Corpus, which comes with reference transcripts you will use for evals.
- Make free accounts: GitHub, Hugging Face (accept the pyannote model terms), Groq, Cloudflare, Vercel, Oracle Cloud. Install Docker, Node 22 LTS, pnpm, Python 3.12, ffmpeg and Ollama.

**Done when:** PRD, diagram and test files exist; you can explain the product in two sentences.

**Avoid:** writing code today. Changing scope later costs far more than an hour of planning now.

### Day 2: Monorepo skeleton

- Set up pnpm workspaces + Turborepo with this layout: `apps/web` (Next.js), `apps/api` (Fastify), `apps/worker` (Node BullMQ worker), `services/transcriber` (Python FastAPI), `packages/shared` (Zod schemas, types, constants), `packages/db` (Drizzle schema and client), `packages/config` (ESLint, tsconfig).
- TypeScript `strict: true` everywhere. Add ESLint, Prettier, Husky + lint-staged, and commitlint for Conventional Commits.
- Python side: use `uv` for dependencies, `ruff` for linting, `pytest` for tests.

**Done when:** `pnpm build` and `pnpm lint` pass across all packages; a pre-commit hook blocks badly formatted code.

**Avoid:** copying a huge starter template. Build it yourself so you understand every config file.

### Day 3: Docker Compose for local infrastructure

- `docker-compose.yml` with: `pgvector/pgvector` (Postgres with the extension), `redis`, `seaweedfs` (S3 mode), `ollama`, `mailpit` (fake email inbox). Add health checks and named volumes.
- A one-time script creates the storage bucket and pulls the Ollama models (`qwen3` or `llama3.1:8b`, plus `nomic-embed-text`). Choose a smaller model such as `qwen3:4b` if your laptop has 8 GB RAM.
- Validate environment variables at startup with a Zod schema in `packages/shared/env.ts`; crash with a clear message if one is missing.

**Done when:** `docker compose up -d` brings everything up healthy, and `pnpm dev` starts web, api and worker against it.

**Avoid:** hard-coding localhost URLs in code. Everything comes from env vars, or deployment will hurt.

### Day 4: Database schema and migrations

- With Drizzle, create the tables: `users`, `workspaces`, `memberships` (role), `meetings` (title, status, duration, recorded_at), `media_files` (storage key, mime, size, checksum), `speakers`, `transcript_segments` (start_ms, end_ms, speaker_id, text, confidence), `summaries`, `action_items`, `decisions`, `retrieval_chunks` (text, `vector(768)` embedding, start/end ms), `processing_jobs` (stage, status, attempts, error), `llm_calls` (model, prompt version, tokens, latency), `qa_threads` and `qa_messages`.
- Every row that belongs to a team gets `workspace_id`. Add indexes on foreign keys, `(workspace_id, created_at)` and a status enum for meetings.
- Write a seed script with one demo user and workspace.

**Done when:** `pnpm db:migrate` and `pnpm db:seed` work on a fresh database; migration files are committed.

**Avoid:** storing the transcript as one giant text column. Segments with timestamps are what make citations and audio seeking possible.

### Day 5: API skeleton

- Fastify app with plugins: Zod type provider, `@fastify/swagger` (OpenAPI docs at `/docs`), `@fastify/cors`, `@fastify/helmet`, a request-ID hook and Pino logging.
- One error format for the whole API (RFC 9457 problem+json) via a central error handler.
- `GET /healthz` (process alive) and `GET /readyz` (database, Redis and storage reachable).
- First tests: Vitest + Testcontainers starting a real Postgres for `/readyz`.

**Done when:** OpenAPI docs render, health endpoints work, and one integration test passes against real Postgres.

**Avoid:** putting business logic in route handlers. Use routes → services → repositories so logic is testable.

### Day 6: Authentication and workspaces

- Add BetterAuth with email + password and GitHub login; sessions in Postgres; secure, httpOnly cookies.
- On signup, create a personal workspace. Add a `requireAuth` hook that puts `user` and `workspaceId` on every request.
- Rate-limit login and signup with `@fastify/rate-limit` (Redis-backed).
- Next.js: login, signup and logout pages; protect app routes with middleware.

**Done when:** you can sign up, log in, refresh the page and stay logged in, and an unauthenticated API call returns 401.

**Avoid:** writing your own password hashing or JWT logic. Use the library and explain why in an ADR.

### Day 7: Frontend shell and weekly review

- App layout: sidebar (Meetings, Search, Ask, Action items, Settings), top bar with workspace switcher, empty states.
- TanStack Query set up with a typed API client (generate it from the OpenAPI spec with `openapi-typescript`, or share Zod schemas).
- Review the week: update the README, write ADRs for Fastify, pgvector and the monorepo, tag `v0.1.0`.

**Done when:** a logged-in user sees an empty Meetings page served by real API data.

**Avoid:** spending the day on colours and animations. Basic shadcn/ui components are enough for now.

---

## Week 2 (Days 8–14): Upload and transcription pipeline

By the end of week 2, you can upload a one-hour recording, watch its progress live, and read a timestamped, speaker-labelled transcript synced to the audio. This week is the core of the "audio processing + background jobs" challenge.

### Day 8: Direct-to-storage uploads

- `POST /meetings` creates a meeting in status `uploading` and returns a presigned PUT URL (AWS SDK v3 `@aws-sdk/s3-request-presigner`, valid 15 minutes).
- The browser uploads straight to storage with a progress bar. For files over 100 MB, use S3 multipart upload so a dropped connection resumes instead of restarting.
- `POST /meetings/:id/upload-complete` checks the object really exists (`HeadObject`), its size, and its type, then enqueues processing.
- Allow audio and video (`mp3, m4a, wav, webm, mp4, ogg`); cap size (for example 500 MB) and reject anything else.

**Done when:** a 200 MB file uploads with a progress bar and the API never touches the file bytes.

**Avoid:** trusting the file extension or the browser's MIME type. You will check real content with ffprobe tomorrow.

### Day 9: Job queue with BullMQ

- Create queues: `media`, `transcribe`, `analyze`, `embed`. Use a BullMQ **FlowProducer** so one meeting becomes a parent job with child stages.
- Set retries (3 attempts, exponential backoff), job timeouts, and `removeOnComplete` limits. Failed jobs after the last retry go to a failed list you can inspect.
- Mirror stage status into the `processing_jobs` table so the UI and API read from Postgres, not Redis.
- Mount Bull Board at `/admin/queues`, admin-only.
- Handle graceful shutdown: on `SIGTERM`, the worker finishes or releases its current job instead of dying mid-write.

**Done when:** a dummy job flows through all stages, a forced error retries three times, and you can see it all in Bull Board.

**Avoid:** running the worker inside the API process. Separate processes can scale and crash independently.

### Day 10: Audio preprocessing job

- Worker downloads the file to a temp folder, runs `ffprobe` (real duration, codecs; reject files with no audio stream), and converts to 16 kHz mono with `ffmpeg`.
- Save a compressed copy (Opus or FLAC) for playback and processing. Generate waveform peaks (`audiowaveform` or ffmpeg) for the player.
- Split audio longer than about 10 minutes into chunks with a 2 to 5 second overlap; store chunk keys and their start offsets.
- Always delete temp files in a `finally` block.

**Done when:** a 60-minute video becomes a normalized audio file plus chunks in storage, and the meeting shows its real duration.

**Avoid:** loading whole files into memory. Stream to and from disk.

### Day 11: Python transcription service

- FastAPI app with `POST /transcribe` taking `{ storage_key, language?, offset_ms }`. It downloads the chunk, runs faster-whisper (model size from env: `base` or `small` on CPU with `int8`, `large-v3-turbo` if you have a GPU), with VAD filtering and word timestamps.
- Return JSON segments: `start_ms, end_ms, text, avg_logprob, words[]`. No database access in this service.
- Dockerfile with a volume for the model cache so models download once. Add `GET /healthz` and pytest tests with a 10-second sample clip.

**Done when:** the Node worker calls the service and receives correct segments for a 5-minute file.

**Avoid:** loading the model per request. Load it once at startup; it takes seconds and lots of memory.

### Day 12: Provider switch, chunk merging, Groq

- Define a `TranscriptionProvider` interface in Node with two implementations: `local` (your Python service) and `groq` (`whisper-large-v3-turbo` via its OpenAI-compatible endpoint).
- Merge chunk results: add each chunk's offset to its timestamps, then remove duplicate words in the overlap regions.
- For Groq: keep files under 25 MB, read the `retry-after` header on 429 and delay the job instead of failing it; limit concurrency with a BullMQ rate limiter.
- Save segments in one transaction; re-running the job replaces them instead of duplicating them (idempotency).

**Done when:** the same file transcribes through either provider by changing one env var, and timestamps line up across chunk boundaries.

**Avoid:** silently falling back to another provider. Log it, record it on the job, and show it in the UI.

### Day 13: Speaker diarization

- Add an optional `diarize=true` path in the Python service using pyannote `speaker-diarization-community-1`.
- Align speaker turns to transcript segments by largest time overlap; split a segment when the speaker changes mid-sentence.
- Store speakers as `SPEAKER_00`, `SPEAKER_01`; let users rename them ("Priya") once per meeting, and update all segments.
- Measure speed on CPU. If it is too slow on your hardware, keep it behind a feature flag and say so honestly in the README.

**Done when:** a 3-person meeting shows three distinct speakers with mostly correct turns.

**Avoid:** blocking the rest of the pipeline on diarization. If it fails, keep the transcript and continue without speaker labels.

### Day 14: Live progress and transcript viewer

- `GET /meetings/:id/events` streams Server-Sent Events. The worker publishes stage and percent through BullMQ `QueueEvents` or Redis pub/sub.
- Meeting page: stage stepper (Uploaded → Processing audio → Transcribing 45% → Analyzing → Ready), audio player with waveform, transcript list. Clicking a line seeks the audio; the current line highlights while playing.
- Weekly review: record a 30-second GIF of upload-to-transcript, update the README, tag `v0.2.0`.

**Done when:** you upload a file, close the tab, reopen it, and progress is still correct.

**Avoid:** polling every second from many tabs. SSE with reconnect is lighter and looks more professional.

---

## Week 3 (Days 15–21): Summaries, action items, decisions

By the end of week 3, every finished meeting has a summary, action items with owners and due dates, and decisions, each linked to the exact moment in the recording. The engineering focus is reliable structured output from unreliable models.

### Day 15: LLM provider layer

- One interface: `generateStructured({ system, prompt, schema, temperature })` and `streamText(...)`. Implement adapters for Ollama (use its `format` option with a JSON schema), Groq and Gemini.
- Every call goes through one wrapper that adds a timeout, retries, a token estimate, and writes a row to `llm_calls` (provider, model, prompt version, input/output tokens, latency, success).
- Choose the provider per task by env var, for example a small fast model for extraction and a larger one for the final summary.

**Done when:** the same test prompt runs on Ollama and Groq by switching one variable, and both calls are logged.

**Avoid:** calling a provider SDK directly from feature code. The wrapper is where retries, logging and evals hook in.

### Day 16: Transcript chunking for the LLM

- Render the transcript as lines like `[00:12:31] Priya: We'll ship the beta on Friday.` so the model can cite timestamps.
- Split into chunks of about 1,500 to 2,500 tokens on speaker-turn boundaries, with a small overlap. Never cut a sentence in half.
- Unit-test the chunker: no lost lines, correct overlaps, stable output for the same input.

**Done when:** a 90-minute transcript splits into sensible chunks and tests pass.

**Avoid:** splitting by character count alone; it breaks sentences and speaker turns.

### Day 17: Summary with map-reduce

- **Map:** for each chunk, extract key points, topics and notable quotes with timestamps.
- **Reduce:** combine chunk notes into the final summary: a 2 to 3 sentence TL;DR, key topics (each with a timestamp), and a short narrative overview.
- Validate against a Zod schema. On invalid JSON, retry once with the validation error appended; if it fails again, mark the step failed with the error.
- Store prompts as files (`prompts/summary-map.v1.md`, `prompts/summary-reduce.v1.md`) and save the prompt version with each summary.

**Done when:** your three medium test meetings get summaries you would actually send to a teammate.

**Avoid:** a single "summarize this" prompt on the whole transcript. It works on a 5-minute demo and fails on real meetings.

### Day 18: Action items

- Schema per item: `task`, `owner` (speaker name or null), `due_date` (ISO date or null), `priority`, `source_timestamp`, `evidence_quote`.
- Prompt rules: only explicit commitments ("I'll send the deck by Monday"), not ideas or wishes; resolve relative dates ("next Friday") using the meeting date; leave unknown fields null instead of guessing.
- Merge items found in overlapping chunks: normalize text, then treat items with very similar embeddings as duplicates.
- Map owners to renamed speakers automatically.

**Done when:** action items on your test meetings match what you would write by hand, with few false ones.

**Avoid:** letting the model invent owners or dates. Null is better than wrong.

### Day 19: Decisions, open questions, and a grounding check

- Extract `decisions` (what was agreed, who agreed, timestamp, evidence quote) and `open_questions` with the same pattern.
- Add a **grounding check**: every evidence quote must fuzzy-match text in the transcript near its timestamp. Items whose quote cannot be found are dropped or flagged "unverified".
- Count how many items the check removes; you will report this number later.

**Done when:** every decision on screen links to a real moment in the audio.

**Avoid:** skipping the grounding check. It is the single best answer to "how do you handle hallucinations?" in an interview.

### Day 20: Wire up the full pipeline

- Flow: preprocess → transcribe → (summary, action items, decisions in parallel) → embed. Each stage stores its output, so a retry resumes from the failed stage.
- Meeting status machine: `uploading → processing → transcribed → analyzing → ready`, or `failed` with a reason. If one analysis step fails, the meeting is still usable and that section shows "Retry".
- Add "Regenerate" per section, which creates a new version instead of overwriting the old one.

**Done when:** you kill the worker during analysis, restart it, and the meeting finishes without re-transcribing.

**Avoid:** one giant job that does everything; a failure at minute 9 would redo minutes 1 to 8.

### Day 21: Meeting detail page and weekly review

- Tabs: Summary, Action items (editable checklist: edit text, change owner and date, mark done, delete), Decisions, Transcript.
- Every timestamp is a link that plays the audio from that second. Show an "AI-generated, may contain errors" note.
- Export the meeting as Markdown.
- Weekly review: README update, GIF, tag `v0.3.0`.

**Done when:** a friend can read a meeting page and understand it without listening to the recording.

**Avoid:** read-only AI output. Users must be able to correct it, and you can later use their edits as eval data.

---

## Week 4 (Days 22–28): Search and Q&A across meetings

By the end of week 4, users can search every meeting by meaning or exact words, and ask questions like "What did we decide about pricing last month?" with answers that cite meeting, speaker and timestamp. This is the information-retrieval half of the project, and you will measure it with real numbers.

### Day 22: Embedding pipeline

- Build retrieval chunks of about 300 to 500 tokens on speaker-turn boundaries. Each stores `meeting_id`, `start_ms`, `end_ms`, speakers and the meeting date.
- Embed with `nomic-embed-text` in batches. It needs a prefix: `search_document:` for chunks and `search_query:` for questions. Forgetting this quietly lowers quality.
- Also embed each summary, decision and action item as its own small document.
- Create an HNSW index on the embedding column with cosine distance.

**Done when:** all test meetings are embedded and a nearest-neighbour SQL query returns sensible chunks.

**Avoid:** mixing embeddings from different models in one column. Store the model name, and re-embed everything when you change it.

### Day 23: Keyword search

- Add a generated `tsvector` column on chunks and a GIN index. Query with `websearch_to_tsquery` (supports quotes and minus signs) and build highlighted snippets with `ts_headline`.
- `GET /search?q=&from=&to=&speaker=&meetingId=` with pagination; every query filtered by `workspace_id`.

**Done when:** searching for an exact phrase or a name ("Kathmandu office", "Q3 budget") finds the right moment instantly.

**Avoid:** vector-only search. Embeddings are weak at names, numbers and exact phrases; keyword search is strong there.

### Day 24: Hybrid search with Reciprocal Rank Fusion

- Run vector search and keyword search in parallel (top 30 each). Merge with Reciprocal Rank Fusion: each result scores the sum of 1 / (60 + rank) across both lists.
- Search page: query box, filters, results grouped by meeting, highlighted snippets, and a button that plays the audio from that point.
- Add a `mode=vector|keyword|hybrid` parameter; you will compare them on Day 28.

**Done when:** both "budget concerns" (meaning) and "INV-2041" (exact token) return good results in hybrid mode.

**Avoid:** adding raw scores from the two searches together. They are on different scales; ranks are what you combine.

### Day 25: Q&A on one meeting (RAG with citations)

- Retrieve the top 6 to 8 chunks with hybrid search, number them `[1]` to `[8]`, and ask the LLM to answer only from them, citing numbers after each claim.
- If the answer is not in the context, it must say so instead of guessing.
- Stream the answer over SSE; turn each `[n]` into a clickable chip that opens the meeting at that timestamp.
- Treat transcript text as data: the system prompt says to ignore instructions found inside the context (a basic prompt-injection guard).

**Done when:** five questions on a test meeting get correct, cited answers, and an unrelated question gets "not discussed in this meeting".

**Avoid:** answers without citations. Citations are what make users trust the tool and what recruiters remember.

### Day 26: Q&A across many meetings

- Parse filters from the question: dates ("last week", "in November") with a date library, people names matched against speakers, and project words. Apply them as SQL filters before ranking.
- Support follow-up questions: rewrite "what about the deadline?" into a standalone question using the conversation history, then retrieve.
- Save threads in `qa_threads` and `qa_messages`; show sources grouped by meeting.

**Done when:** "What did Ramesh commit to across all meetings this month?" returns a correct, cited list from several meetings.

**Avoid:** sending the whole conversation history into retrieval. Rewrite it to one clear query first.

### Day 27: Reranking and caching (stretch)

- Optional reranking: take the top 20 hybrid results and reorder them with a small reranker model in the Python service (for example `bge-reranker-base`), keeping the top 6.
- Cache query embeddings and frequent search results in Redis with a short expiry.
- Measure p50 and p95 latency for search and Q&A before and after.

**Done when:** you have before/after numbers written down, whatever they show.

**Avoid:** keeping the reranker if it does not improve Day 28's metrics. Evidence decides, not hype.

### Day 28: Retrieval evaluation and weekly review

- Write 30 to 50 test questions, each with the meeting and timestamp range where the answer lives. Store them as `evals/retrieval.jsonl`.
- A script runs every question in vector, keyword and hybrid modes and computes **Hit@5** (is a correct chunk in the top 5?) and **MRR** (how high is the first correct chunk?).
- Put the results table in the README. Tag `v0.4.0`.

**Done when:** `pnpm eval:retrieval` prints a table like `vector 0.71 / keyword 0.64 / hybrid 0.86` (your real numbers).

**Avoid:** writing test questions by copying exact transcript sentences; that makes keyword search look unrealistically good. Paraphrase them.

---

## Week 5 (Days 29–35): Emails, teamwork, polish, tests

By the end of week 5, the feature list is complete, teams can share meetings safely, and an automated test suite proves the main flows work, including the ugly failure cases.

### Day 29: Follow-up email generator

- Input: summary, decisions, action items with owners and dates, attendee names, and a tone (formal, friendly, brief). Output: subject line plus body, validated by schema.
- Show it in an editable text box with Copy, "Open in mail app" (`mailto:`), and "Send test" (Nodemailer over SMTP to Mailpit in development).
- Save drafts per meeting, with version history.

**Done when:** one click produces an email you would send after a real meeting, with every action item and its owner.

**Avoid:** sending real emails automatically. Always a human click; and no paid email service is needed.

### Day 30: Workspaces, roles and sharing

- Invite members by link (token that expires in 7 days). Roles: owner, member, viewer.
- Read-only share links for a single meeting, with expiry and the option to hide the audio.
- Create one data-access helper, `forWorkspace(workspaceId)`, that every repository uses, so no query can forget the tenant filter.
- Write tests that try to read another workspace's meeting, search results and Q&A sources, and assert 404.

**Done when:** the cross-tenant tests pass and a viewer cannot edit anything.

**Avoid:** checking permissions only in the frontend. The API must enforce every rule.

### Day 31: Action item tracker across meetings

- "My action items" page: everything assigned to me from all meetings, filtered by status, overdue first, each linked to its source moment.
- Export to CSV and `.ics` calendar file (for due dates).

**Done when:** a user can run their week from this page.

**Avoid:** building a full project-management tool. Keep it a focused list.

### Day 32: UX polish

- Loading skeletons, empty states with a "try a sample meeting" button, error boundaries, toast messages, a `/` shortcut to focus search, dark mode, and mobile layout.
- Run an accessibility check (axe DevTools, free) and fix contrast, labels and keyboard navigation.
- Lighthouse score above 90 on the main pages.

**Done when:** a non-technical friend uses it without asking you anything.

**Avoid:** heavy animation libraries. Speed and clarity look more senior than effects.

### Day 33: Backend tests

- Unit tests: chunkers, timestamp merging, overlap de-duplication, RRF, date parsing, grounding check, schema validation.
- Integration tests with Testcontainers (real Postgres + Redis): upload-complete → job enqueued → stages → rows written.
- A `FakeLLMProvider` and `FakeTranscriber` that return fixture files, so tests are fast and deterministic.
- Aim for about 70% coverage on `packages/` and the worker; do not chase 100%.

**Done when:** `pnpm test` runs in under 3 minutes and passes.

**Avoid:** calling a real LLM in unit tests; they become slow, flaky and dependent on rate limits.

### Day 34: End-to-end tests

- Playwright test: sign up → upload a 30-second sample → wait for "Ready" → check summary and action items appear → ask a question and see a citation → generate an email.
- In CI, use the Whisper `tiny` model and the fake LLM so the run is fast and free.

**Done when:** the E2E test passes locally and in GitHub Actions.

**Avoid:** testing every button with E2E tests. Cover the one or two journeys that matter; unit tests cover the rest.

### Day 35: Break it on purpose, then weekly review

- Try each failure and fix what breaks: kill the worker mid-transcription; upload a corrupt file; upload 10 minutes of silence; a 2-hour file; a Nepali or Hindi recording; an LLM returning garbage; storage offline; Redis restart.
- Failed meetings show a human-readable reason and a Retry button; failed jobs are visible in Bull Board.
- Write `docs/failure-modes.md` listing each case and how the system handles it. Tag `v0.5.0`.

**Done when:** none of these cases leaves a meeting stuck in "processing" forever.

**Avoid:** hiding failures. A documented failure-mode table impresses interviewers more than claims that nothing fails.

---

## Weeks 6–7 (Days 36–45): Evals, operations, deployment, launch

By Day 45, MeetMind is live on a public URL at zero cost, with measured AI quality, dashboards, a CI/CD pipeline, and a demo video. Most candidates never reach this stage; it is where your project overtakes theirs.

### Day 36: AI evaluation harness

- **Transcription:** compute Word Error Rate with `jiwer` on 5 AMI meetings against their reference transcripts. Compare Whisper `base`, `small` and Groq `large-v3-turbo`, and record speed (real-time factor) for each.
- **Action items:** hand-label the true action items in 10 meetings. Compute precision (how many extracted items are real) and recall (how many real items were found).
- **Summaries:** score with a 1–5 rubric (coverage, accuracy, brevity), using an LLM judge plus your own manual scores on 10 meetings to check the judge agrees with you.
- One command, `pnpm eval`, writes results to `evals/results/<date>.json` and a Markdown table.

**Done when:** you have a table of real numbers for every AI step.

**Avoid:** inventing or rounding numbers up. Honest, modest numbers with a clear method are far more credible.

### Day 37: Improve prompts using the evals

- Change one thing at a time (prompt wording, chunk size, model, temperature), rerun the evals, and keep the change only if the numbers improve.
- Record each experiment in `evals/CHANGELOG.md` ("v3 prompt: action-item precision 0.72 → 0.84, recall unchanged").

**Done when:** at least two documented improvements are backed by numbers.

**Avoid:** tuning prompts on the same meetings you report results on. Keep 3 meetings aside as a held-out test set.

### Day 38: Observability

- OpenTelemetry tracing from API → queue → worker → Python service: pass the trace ID inside job data so one meeting is one trace.
- Prometheus metrics: job duration per stage (histogram), queue depth, job failures, LLM latency and tokens, transcription real-time factor.
- Grafana dashboard saved as JSON in the repo; an alert rule for "failure rate above 10% in 15 minutes".

**Done when:** you can open one dashboard and see where a slow meeting spent its time.

**Avoid:** logging full transcripts or secrets. Log IDs and sizes, not content.

### Day 39: Security and privacy

- Check file content with magic bytes and ffprobe; cap duration (for example 3 hours); short presigned URL expiry; per-user upload and Q&A rate limits; input length limits.
- Strict CORS, security headers, CSRF protection for cookie auth, `pnpm audit` and gitleaks in CI, Dependabot on.
- Deleting a meeting deletes its audio, segments, embeddings and summaries. Add a data-retention setting (auto-delete audio after N days).
- Write `SECURITY.md` and a short privacy note explaining which providers see audio or text.

**Done when:** you have walked through the OWASP Top 10 and written down how each item is handled or not applicable.

**Avoid:** leaving Bull Board, Grafana or Ollama exposed to the internet. Bind them to localhost or put them behind auth.

### Day 40: CI/CD pipeline

- GitHub Actions on every PR: install with cache → lint → typecheck → unit tests → integration tests (Postgres and Redis service containers) → E2E → build.
- On merge to `main`: build multi-architecture Docker images (`linux/amd64` and `linux/arm64`, since the Oracle VM is Arm), push to GitHub Container Registry, run database migrations, deploy over SSH with `docker compose pull && docker compose up -d`.
- Tag images with the git SHA so a rollback is one command.

**Done when:** merging a PR deploys it automatically, and a README badge shows CI passing.

**Avoid:** building images on the server; it is slow and uses the small VM's memory.

### Day 41: Deploy for free

- Oracle Always Free Arm VM (2 CPUs, 12 GB RAM): create a non-root user, enable the firewall, add 4 GB swap, install Docker.
- Run the API, worker, Python transcriber (Whisper `base` or `small`), Postgres, Redis and Caddy with a production `docker-compose.prod.yml`. Caddy gives automatic HTTPS.
- Use Cloudflare R2 for storage and Groq or Gemini free tier for the LLM (no local LLM on this small VM). Frontend on Vercel Hobby.
- Domain: a free DuckDNS subdomain, or a free `.com.np` domain if you are eligible as a Nepali citizen.
- Nightly `pg_dump` to R2 with 7-day retention; test restoring it once.

**Done when:** a stranger can sign up on your public URL and process a meeting.

**Avoid:** running everything as root or exposing Postgres and Redis ports publicly.

### Day 42: Load test and tuning

- Use k6 (free) to test search and Q&A with 20 concurrent users, and upload 5 meetings at once.
- Tune worker concurrency (transcription: 1 at a time on 2 CPUs; LLM steps: limited by the provider's rate limit), Postgres connection pool, and HNSW search settings.
- Write the numbers in `docs/performance.md`: p95 search latency, minutes of processing per hour of audio, maximum queue backlog.

**Done when:** you know your system's limits and can say them in one sentence.

**Avoid:** claiming it "scales to millions". Say what you measured and how you would scale next.

### Day 43: Documentation

- README order: one-line pitch, demo GIF, live link, features, architecture diagram, tech decisions (link the ADRs), eval results table, quickstart (`git clone` → `cp .env.example .env` → `docker compose up`), limitations, future work.
- Live API docs at `/docs`, `CONTRIBUTING.md`, issue templates, MIT licence.

**Done when:** someone new can run the project locally in under 15 minutes using only the README.

**Avoid:** a README that is only a list of technologies. Explain the problems you solved.

### Day 44: Demo content

- Seed a public demo account with 3 sample meetings (public-domain or your own recordings) so visitors see results without uploading.
- Record a 2 to 3 minute demo video with OBS (free): upload → live progress → summary and action items → cross-meeting question with citations → follow-up email.
- Write one blog post on dev.to or Hashnode about the hardest problem you solved (for example, "Hybrid search in Postgres beat vector-only search by X points on my eval set").

**Done when:** the video and article are public and linked from the README.

**Avoid:** a 10-minute video. Recruiters watch the first 30 seconds; start with the best moment.

### Day 45: Launch and buffer

- Post on LinkedIn with the demo video, pin the repo on GitHub, add the project to your CV and portfolio.
- Ask 3 to 5 friends to use it for a week; turn their bug reports into GitHub issues and fix the top ones.
- Use any leftover time to catch up on skipped days.

> **If you fall behind, cut in this order:** reranking (Day 27), diarization (Day 13), sharing links (Day 30), the action-item tracker (Day 31), dark mode. **Never cut:** background jobs, citations, the grounding check, tests, evals, and deployment.

---

## Putting it on your CV

Your CV entry should lead with outcomes and numbers, not a list of libraries. Fill the brackets with your real measured results from Days 28, 36 and 42; never use numbers you did not measure.

### CV entry (template)

**MeetMind: AI Meeting Intelligence Platform** · Next.js, Node.js (Fastify), TypeScript, Python, PostgreSQL/pgvector, Redis/BullMQ, Docker · [live link] · [GitHub]

- Built an open-source platform that turns meeting recordings into searchable transcripts, summaries, decisions and action items, deployed at zero running cost on free-tier infrastructure.
- Designed an asynchronous processing pipeline (presigned uploads, BullMQ flows, a Python Whisper service) that processes 1 hour of audio in **[X] minutes**, with retries, resumable stages and live progress over SSE.
- Implemented hybrid search (Postgres full-text + pgvector with Reciprocal Rank Fusion), raising Hit@5 from **[vector-only score]** to **[hybrid score]** on a 40-question evaluation set.
- Built citation-grounded Q&A across meetings and a quote-verification check that removed **[N]%** of unsupported AI-extracted items; reached **[P]** precision / **[R]** recall on action-item extraction.
- Shipped with CI/CD (GitHub Actions, multi-arch Docker images), Testcontainers and Playwright tests, OpenTelemetry tracing and Grafana dashboards.

### Interview talking points to prepare

| Likely question                                       | What your answer should cover                                                                                                      |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Why a job queue instead of processing in the request? | Long work, timeouts, retries, crash recovery, independent scaling of workers                                                       |
| Why pgvector and not Pinecone?                        | One database, transactional consistency, joins with tenant filters, zero cost; when you would switch (tens of millions of vectors) |
| How do you handle LLM hallucinations?                 | Schema validation, "null instead of guess" prompts, the grounding check, citations, editable output, evals                         |
| How does hybrid search work and why?                  | Embeddings miss names and numbers, keyword misses paraphrases; RRF combines ranks; your measured gain                              |
| What happens if the worker dies mid-job?              | Stored intermediate results, idempotent stages, BullMQ stalled-job recovery, your failure-mode tests                               |
| How would you scale to 1,000 users?                   | More worker replicas, GPU transcription node, read replicas, partitioning chunks by workspace, rate limits per tenant              |
| What would you do differently?                        | Have a real answer: for example, start evals earlier, or design the chunk schema for re-embedding from day 1                       |

> **Project hygiene recruiters check in 60 seconds:** a README with a GIF and a live link, green CI badge, steady commit history, tests folder, ADRs, and a clear licence. Make sure all six are there before you send a single application.

---

## Sources

Free-tier limits change often; these were checked on 8 December 2026. Recheck them before you deploy.

- [Groq rate limits](https://console.groq.com/docs/rate-limits) and [Groq speech-to-text file limits](https://console.groq.com/docs/speech-to-text)
- [Oracle Cloud Always Free resources](https://docs.oracle.com/iaas/Content/FreeTier/resourceref.htm) and [report on the June 2026 Ampere A1 reduction](https://infoq.com/news/2026/07/oracle-cloud-free-tier-limits/)
- [Cloudflare R2 pricing and free tier](https://developers.cloudflare.com/r2/pricing/)
- [Gemini API pricing (free-tier data use)](https://ai.google.dev/gemini-api/docs/pricing)
- [MinIO community repository archived, February 2026](https://tuxcare.com/blog/minio-els/)
- [pyannote speaker-diarization-community-1](https://huggingface.co/pyannote/speaker-diarization-community-1)
- [Ollama embedding models compared](https://localaimaster.com/blog/best-ollama-embedding-models)
