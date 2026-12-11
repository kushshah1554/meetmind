# MeetMind — Product Requirements (v1)

*Dec 12, 2026 · Owner: Chahana Shah · Status: Draft*

## In two sentences

MeetMind turns meeting recordings into searchable transcripts, summaries, decisions and action items, and every claim links back to the moment in the audio. It is open source, self-hostable and costs nothing to run.

## Problem

Small teams and student groups record meetings but never re-watch them. Decisions get lost, nobody remembers who agreed to do what, and "what did we decide about X three weeks ago?" means scrubbing through hours of video. Paid tools (Otter, Fireflies) cost money, send private audio to third parties, and give AI output you cannot check.

## Target user

- **Primary:** small teams (2–15 people): student project groups, clubs, early-stage startups, open-source maintainers.
- **Their situation:** they already record calls (Zoom, Meet, phone), have no budget, and care about privacy.
- **Job to be done:** "After a meeting, tell me what we decided and what I owe, and let me find anything we said later."

## Features (v1 scope: the 8 features)

| # | Feature | What the user gets |
|---|---|---|
| 1 | **Upload & processing** | Upload audio/video up to 60+ min straight to storage; live progress (stage + %) while it is processed in the background |
| 2 | **Transcription** | Timestamped transcript (local faster-whisper or Groq); click any line to play audio from that second |
| 3 | **Speaker labels** | "Who said what" via diarization; rename `SPEAKER_00` to "Priya" once per meeting |
| 4 | **Summary** | Concise summary of long meetings (map-reduce over chunks) |
| 5 | **Action items** | Task, owner, due date, evidence quote and timestamp; editable; "My action items" page with CSV and `.ics` export |
| 6 | **Decisions & open questions** | What was agreed and what is unresolved, each grounded in a real quote; unverified items flagged |
| 7 | **Search & Q&A with citations** | Hybrid (keyword + semantic) search across all meetings; ask questions and get answers citing meeting, speaker and timestamp |
| 8 | **Follow-up email & sharing** | One-click follow-up email draft (copy / `mailto:`); workspaces with owner/member/viewer roles and read-only share links |

## Success criteria

- A 60-minute recording processes end to end without timeouts; failed steps retry and resume.
- Every decision, action item and Q&A answer links to a real moment in the audio.
- Measured, published numbers: word error rate (AMI corpus), action-item precision/recall (10 hand-labelled meetings), retrieval hit rate, summary rubric score.
- No user can read another workspace's data (enforced by cross-tenant tests).
- `docker compose up` runs the whole stack; production runs at $0/month.

## Non-goals (v1)

- No live meeting bots or real-time transcription (no joining Zoom/Meet calls).
- No Zoom, Meet, Slack or calendar integrations.
- No billing, plans or payments.
- No mobile app (responsive web only).
- No automatic email sending: a human always clicks send.
- Not a project-management tool: the action-item tracker stays a focused list.

These go under "Future work" in the README until the core is deployed and tested.

## Constraints

- **Zero cost:** free tiers only (Groq, Gemini, Cloudflare R2, Vercel Hobby, Oracle Always Free 2 CPU / 12 GB).
- **Privacy:** confidential audio stays on local models; free cloud APIs (Gemini, Groq) only for demo meetings.
- **AI output is untrusted:** validated against a schema, grounded against the transcript, and editable by the user.

## Test data

10–15 recordings: 3 short (2–5 min), 5 medium (20–40 min), 2 long (60+ min), 1 non-English, 1 noisy. Sources: own calls (with consent) and the AMI Meeting Corpus (reference transcripts for evals).
