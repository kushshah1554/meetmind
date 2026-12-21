# MeetMind

[![CI](https://github.com/kushshah1554/meetmind/actions/workflows/ci.yml/badge.svg)](https://github.com/kushshah1554/meetmind/actions/workflows/ci.yml)

Turns meeting recordings into searchable transcripts, summaries, decisions and action items, with every claim linked back to the moment in the audio. Open source, self-hostable, free to run.

![Architecture](docs/architecture.svg)

The diagram shows the target design; see the status below for what exists today.

![Uploading a recording and reading its transcript](docs/demo.gif)

## Status: v0.4.0 (search and Q&A)

Working now:

- Sign up and log in (email and password, or GitHub), with a personal workspace per user
- Upload audio or video straight to storage, with resume for large files
- Background processing with retries and live progress
- Transcripts from a local Whisper model or Groq, with optional speaker labels
- A meeting page with an audio player, waveform and clickable transcript
- A summary per meeting (TL;DR, topics linked to the audio, overview), written chunk by chunk and then combined
- Action items with owner, deadline and the exact quote, each checked against the transcript
- Decisions (who agreed) and open questions, each with a quote that links to the audio; anything
  whose quote is not in the transcript is flagged unverified and hidden
- Summary, action items and decisions run side by side; one failing leaves the rest usable, and
  each can be retried or regenerated as a new version

- Tabs for summary, action items, decisions and transcript; action items can be ticked off,
  corrected and deleted; the meeting exports as Markdown

- Search across meetings by keywords, meaning or both (`mode=hybrid|keyword|vector`);
  `pnpm --filter @meetmind/worker embed:all` indexes older meetings
- An Ask tab per meeting and an Ask page across all of them, with citations, follow-ups and saved
  conversations
- A follow-up email per meeting in three tones, listing every action item and owner, with edit
  history, Copy, `mailto:` and a test send to yourself
- Invite people to a workspace as members or viewers, and share one meeting read only by link,
  with expiry and optionally without audio
- An action item page across meetings: yours or everyone's, overdue first, each playable from its
  source moment, with CSV and calendar (`.ics`) export
- A sample meeting to try without uploading, `/` to jump to search, light and dark themes, and a
  layout that works on a phone
- Optional reranking (`RERANK=true`) and short-lived caching; see [latency](docs/performance.md)

See the [product requirements](docs/PRD.md).

## Retrieval quality

40 questions in [`evals/retrieval.jsonl`](evals/retrieval.jsonl), each naming the meeting and the
moment that answers it. Hit@5 is the share with a correct chunk in the first five results; MRR is
the mean of 1 / position of the first correct one.

| Setup                              | Hit@5 |  MRR |
| ---------------------------------- | ----: | ---: |
| Vector                             |  0.78 | 0.62 |
| Keyword (all words must match)     |  0.30 | 0.29 |
| Hybrid (the search page)           |  0.85 | 0.73 |
| Ask retrieval (any word may match) |  0.95 | 0.85 |
| Hybrid + reranker                  |  0.97 | 0.88 |
| Ask retrieval + reranker           |  0.97 | 0.94 |

Read these as a comparison, not as quality in general: the corpus is 7 recordings of mock
interviews (one uploaded three times), about 30 chunks, and the questions were written by an AI
model that had read the transcripts. The reranker helps here but adds about 3.4 s per query on a
CPU, so it is off by default.

Run it with `pnpm --filter @meetmind/api eval -- --rerank`. The questions point at meeting ids in
the author's database; to evaluate your own meetings, replace them.

## Quickstart

You need Node 22+, pnpm, Docker, [ffmpeg](https://ffmpeg.org) and [uv](https://docs.astral.sh/uv/). The first run downloads about 3 GB of AI models.

```bash
git clone https://github.com/kushshah1554/meetmind.git
cd meetmind
cp .env.example .env    # then set BETTER_AUTH_SECRET: openssl rand -base64 48
pnpm install
pnpm infra:init         # starts the services, creates the bucket, pulls the models
pnpm db:migrate
pnpm dev
```

Open http://localhost:3000 and sign up. API docs are at http://localhost:4000/docs, and outgoing test mail at http://localhost:8025.

The job queues are at http://localhost:3000/admin/queues. To get in, sign up, copy your user id from http://localhost:3000/api/me into `ADMIN_USER_IDS` in `.env`, and restart `pnpm dev`.

Speech is transcribed by `services/transcriber` with the model named in `WHISPER_MODEL`; the first start downloads it. To run it in Docker instead, build `services/transcriber` and mount a volume at `/models`.

To use Groq's hosted Whisper instead, set `TRANSCRIPTION_PROVIDER=groq` and `GROQ_API_KEY` in `.env`; your audio is then sent to Groq. There is no automatic fallback between the two.

### Observability

Metrics, traces and a Grafana dashboard are optional: `docker compose --profile observability up -d`, then see [docs/observability.md](docs/observability.md).

### Language model

To run Ollama on an NVIDIA GPU (much faster), install the host's nvidia-container-toolkit and start it with `docker compose -f docker-compose.yml -f docker-compose.gpu.yml up -d ollama`.

`LLM_PROVIDER` chooses `ollama` (local, the default), `groq` or `gemini`. `LLM_EXTRACT` and `LLM_SUMMARY` override it for one task, as `provider` or `provider:model`. `pnpm llm:check` sends a test prompt through the configured one and shows what was logged in `llm_calls`.

With Groq or Gemini, transcripts leave your machine. Google may use free-tier Gemini prompts to improve its products, so use it only with demo meetings, never real confidential recordings.

### Speaker labels (optional, off by default)

The transcript can say who spoke, using [pyannote community-1](https://huggingface.co/pyannote/speaker-diarization-community-1):

1. Accept the model's conditions on that page and create a read token in your Hugging Face settings.
2. `cd services/transcriber && uv sync --group diarize`
3. Set `DIARIZE=true` and `HF_TOKEN=...` in `.env`, then restart `pnpm dev`.

If it fails, the meeting keeps its transcript without names. It is off by default because it is slow on a CPU and needs the extra setup above. In one test on a laptop, a 4:24 interview with four people was ready within 4 minutes of upload (including Groq transcription). All four were found, with a few turns given to the wrong person.

GitHub login is optional: create an OAuth app with the redirect URI `http://localhost:3000/api/auth/callback/github` and put its ID and secret in `.env`.

## Commands

| Command                    | What it does                                     |
| -------------------------- | ------------------------------------------------ |
| `docker compose up -d`     | Start Postgres, Redis, storage, Ollama, Mailpit  |
| `pnpm dev`                 | Run web, API, worker and transcriber             |
| `pnpm test`                | All tests (needs Docker running)                 |
| `pnpm coverage`            | Tests with a line coverage check (at least 70%)  |
| `pnpm e2e`                 | Sign up, upload, ask and email in a real browser |
| `pnpm lint` / `typecheck`  | Static checks                                    |
| `pnpm build`               | Production build                                 |
| `pnpm db:generate`         | Write a migration after a schema change          |
| `pnpm db:migrate` / `seed` | Apply migrations / add demo data                 |

What happens when a step fails, and how each case was checked, is in [docs/failure-modes.md](docs/failure-modes.md).

`pnpm e2e` needs the Docker services up and Chrome installed. It runs the app on its own ports, with its own database, queue and bucket, a real Whisper `tiny` and a fake language model, so it never touches your data. CI runs it too (`.github/workflows/ci.yml`).

## Layout

| Path                   | Contents                                    |
| ---------------------- | ------------------------------------------- |
| `apps/web`             | Next.js frontend                            |
| `apps/api`             | Fastify API: routes, services, repositories |
| `apps/worker`          | Background jobs                             |
| `services/transcriber` | Python transcription service                |
| `packages/db`          | Drizzle schema, migrations, client          |
| `packages/shared`      | Zod schemas and environment validation      |
| `packages/config`      | Shared ESLint and TypeScript settings       |

## Decisions

- [001: BetterAuth for authentication](docs/adr/001-better-auth.md)
- [002: Fastify for the API](docs/adr/002-fastify.md)
- [003: pgvector for vector search](docs/adr/003-pgvector.md)
- [004: One monorepo](docs/adr/004-monorepo.md)

## License

[MIT](LICENSE)
