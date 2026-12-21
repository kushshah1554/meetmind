# Security

## Reporting a problem

Use **Report a vulnerability** under this repository's Security tab (a private GitHub advisory),
not a public issue. Say what you found, how to repeat it, and what it let you do. MeetMind is a
personal project built without a team, so expect a reply within a week, not a day.

Supported: the latest commit on `main`. There are no other maintained versions.

## What is protected, and how

| Area         | What the code does                                                                                                                                                                                                                                                                                                                                                                            |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Uploads      | Size cap (500 MB), allowed extensions only, presigned URLs that expire after 15 minutes and sign the exact size and type. On completion the API checks the stored size and type, then the **first bytes** against the announced type (MP3, WAV, Ogg, WebM, MP4); a mismatch deletes the file. The worker then runs ffprobe, rejects files without audio, and refuses recordings over 4 hours. |
| Storage keys | Built from ids only, so a file name never reaches storage.                                                                                                                                                                                                                                                                                                                                    |
| Rate limits  | Per address on sign-in, search, sharing and email; per **user** on creating uploads (20 an hour) and asking questions (10 a minute). Counters live in Redis.                                                                                                                                                                                                                                  |
| Input limits | Every request body is validated with a schema that has a maximum length.                                                                                                                                                                                                                                                                                                                      |
| Web origin   | CORS allows only `WEB_ORIGIN`. Any browser request that changes data from another origin is refused (403), so a cookie cannot be used from another site. Cookies are `HttpOnly` and `SameSite=Lax`.                                                                                                                                                                                           |
| Headers      | `helmet` on the API; `nosniff`, frame denial, referrer and permissions policies, HSTS on the pages. There is **no Content-Security-Policy** on the pages yet.                                                                                                                                                                                                                                 |
| Access       | Every query is scoped to a workspace, and the database refuses a row that points into another one. Viewers cannot change anything. Bull Board is for listed admin ids only.                                                                                                                                                                                                                   |
| Deleting     | Deleting a meeting deletes its recording and every file stored under it, its queued jobs, then its database rows (segments, speakers, summaries, action items, decisions, search index, emails, share links) and any cross-meeting question thread whose answer quotes it. An owner can also set a workspace to delete recordings after 7, 30, 90 or 365 days; transcripts stay.              |
| Services     | Postgres, Redis, storage, Ollama, Prometheus, Grafana and Jaeger listen on `127.0.0.1` only. Never publish them. If you deploy, keep them off the public network and put Bull Board and Grafana behind a login.                                                                                                                                                                               |
| Secrets      | `.env` is not committed. CI scans the whole git history with gitleaks and audits production dependencies; Dependabot proposes updates weekly.                                                                                                                                                                                                                                                 |
| Logs         | Request ids, sizes and statuses. Not transcripts, questions, tokens or audio.                                                                                                                                                                                                                                                                                                                 |

The OWASP Top 10 walk-through is in [docs/owasp.md](docs/owasp.md) and which provider sees what in
[docs/privacy.md](docs/privacy.md).

## Known gaps

- No Content-Security-Policy on the web pages.
- No virus scan. A file that is valid audio is processed; ffmpeg runs with restricted input
  protocols but decoders are a large attack surface.
- Deleted recordings may remain in storage backups or provider logs you control.
- Audio or text already sent to an external provider (see the privacy note) is under that
  provider's retention, not ours.
- Sign-in has no second factor and no lockout beyond the rate limit.
