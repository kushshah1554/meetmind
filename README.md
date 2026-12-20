# MeetMind

Turns meeting recordings into searchable transcripts, summaries, decisions and action items, with every claim linked back to the moment in the audio. Open source, self-hostable, free to run.

![Architecture](docs/architecture.svg)

The diagram shows the target design; see the status below for what exists today.

![Uploading a recording and reading its transcript](docs/demo.gif)

## Status: v0.2.0 (uploads and transcription)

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

Meetings are embedded for search; `pnpm --filter @meetmind/worker embed:all` indexes older ones. Search combines keywords and meaning (`mode=hybrid|keyword|vector`). Each meeting has an Ask tab that answers from its transcript, with citations. The Ask page does the same across all meetings, with follow-ups and saved conversations. See the [product requirements](docs/PRD.md).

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

### Language model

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

| Command                    | What it does                                    |
| -------------------------- | ----------------------------------------------- |
| `docker compose up -d`     | Start Postgres, Redis, storage, Ollama, Mailpit |
| `pnpm dev`                 | Run web, API, worker and transcriber            |
| `pnpm test`                | All tests (needs Docker running)                |
| `pnpm lint` / `typecheck`  | Static checks                                   |
| `pnpm build`               | Production build                                |
| `pnpm db:generate`         | Write a migration after a schema change         |
| `pnpm db:migrate` / `seed` | Apply migrations / add demo data                |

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
