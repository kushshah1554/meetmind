# Privacy: who sees your meetings

Everything runs on your own machine **unless** you choose an outside provider in `.env`. The default
sends nothing out. This table says what leaves when you switch each one on.

| Setting                                  | Provider                            | What it receives                                                                                                 |
| ---------------------------------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `TRANSCRIPTION_PROVIDER=local` (default) | Whisper in `services/transcriber`   | Nothing leaves your machine.                                                                                     |
| `TRANSCRIPTION_PROVIDER=groq`            | Groq                                | **The audio** of every meeting, in chunks.                                                                       |
| `DIARIZE=true`                           | pyannote, local                     | Nothing leaves. Your `HF_TOKEN` is used once to download the model.                                              |
| `LLM_PROVIDER=ollama` (default)          | Ollama, local                       | Nothing leaves.                                                                                                  |
| `LLM_PROVIDER=groq`                      | Groq                                | **Transcript text** for summaries, action items and decisions, and the text of questions and retrieved passages. |
| `LLM_PROVIDER=gemini`                    | Google                              | The same text as Groq.                                                                                           |
| `LLM_EXTRACT` / `LLM_SUMMARY`            | as above                            | Per task; mix providers if you like.                                                                             |
| Embeddings, reranking                    | Ollama and the local Python service | Nothing leaves.                                                                                                  |
| `SMTP_URL`                               | your mail server                    | The follow-up emails you send. Mailpit in development keeps them local.                                          |
| GitHub sign-in                           | GitHub                              | Your GitHub login, only to sign in.                                                                              |
| `pnpm eval`                              | Groq (judge)                        | Only the public AMI meetings, never yours.                                                                       |

Providers keep data under their own terms: check them before pointing a real meeting at one. Free
tiers in particular may use inputs to improve their products.

## Where your data is kept

- **Postgres:** transcripts, summaries, action items, decisions, questions and answers, drafts of
  emails, search vectors, and a log of each LLM call (provider, model, prompt version, token counts
  and timing, but not the prompt or answer).
- **Object storage:** the original upload, the processed audio and its chunks.
- **Redis:** job queues and rate-limit counters. A transcription job keeps its finished chunks, which
  are transcript text, until the job is removed: 7 days after it completes, when its meeting is
  deleted, or by hand in Bull Board for a failed one.
- **Logs and metrics:** ids, sizes, durations, statuses. Not transcripts or audio.

## Deleting

- **One meeting:** the _Delete meeting_ button removes its files and rows (see SECURITY.md).
- **Recordings after a time:** Settings, _Recordings_, for the workspace owner. Transcripts remain.
- Deleting a meeting also removes cross-meeting question threads whose answer quotes it.
