# Failure modes

What happens when things go wrong, and how that was checked. "Tried" means I made it
happen on a running stack (own Redis, storage and database; real Whisper `tiny`; a fake
model) and watched the meeting. "Read" means only the code was read, and nothing was run.

A meeting is never left in "processing" with nothing working on it: it either finishes,
or it is marked **failed** with a reason, and a **Retry** button runs the failed stages
again (`POST /meetings/:id/retry`). Failed jobs also stay in Bull Board, with the raw error.

| Case                                | What happens                                                                                                                                                                                                                       | Checked                                                             |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Worker killed (`kill -9`) mid-stage | BullMQ's stalled-job check (30 s) hands the job to the next worker. The stage runs again from its start (chunks already transcribed are kept). It finished with no manual step.                                                    | Tried, in the audio stage of a 2-hour file                          |
| No worker running at all            | Meetings stay "processing" until one starts, since nothing can work on them. This is the one case a person cannot fix from the page.                                                                                               | Read                                                                |
| Corrupt file                        | `ffprobe` rejects it. The meeting fails in 2 s with "Not a readable audio or video file", with no retries, as retrying cannot help.                                                                                                | Tried: random bytes, a text file named `.wav`                       |
| Truncated recording                 | The audio that is there is processed, and the meeting is "ready". Nothing says the end is missing.                                                                                                                                 | Tried                                                               |
| 10 minutes of silence               | "Ready" with no transcript. The summary says "No speech was found in this recording", and the transcript tab says so too.                                                                                                          | Tried                                                               |
| 2-hour file                         | Cut into 13 chunks, each transcribed on its own, with progress. Ready in 106 s for silence; speech takes real time (about the length of the audio on a CPU with `base`).                                                           | Tried with silence only, so transcription speed is **not** measured |
| Hindi or Nepali recording           | Whisper detects the language. The grounding check had a bug: it dropped vowel signs, so words became single letters and invented quotes could pass. Fixed, with a test. The audio path itself is **untested**: I had no recording. | Bug found by reading, fixed and tested. Audio: not tried            |
| Model returns garbage               | Each analysis part fails on its own ("Not valid JSON"). The meeting is still "ready": transcript, search and playback work. Each part has its own Retry.                                                                           | Tried                                                               |
| Storage offline                     | The stage retries 3 times (5 s, 10 s), then the meeting fails with "The media step failed. It is usually temporary, so try again." After storage is back, Retry resumed it to "ready".                                             | Tried                                                               |
| Redis restarts (with its data)      | Workers and the API reconnect. The in-flight job finished and the meeting reached "ready".                                                                                                                                         | Tried                                                               |
| Redis loses its data                | Every job is gone, and the meeting used to stay "processing" forever. **Found and fixed**: the worker checks at start and every 5 minutes for unfinished meetings with no job in Redis, and starts them over.                      | Tried before and after the fix, and covered by a test               |
| A stage hangs                       | Each stage has a timeout (audio 30 min, transcription 3 h, analysis 90 min). It then fails with "took too long", or is retried.                                                                                                    | Tested (unit test), not on a real hang                              |
| Rate limit from the transcriber API | The job waits and is not counted as an attempt; the queue is held back.                                                                                                                                                            | Tested (unit test)                                                  |
| Speaker labelling fails             | The transcript is kept without names; the page says so.                                                                                                                                                                            | Read                                                                |

## What a person is told

Raw errors can contain hosts, ports and keys, so they are not shown. The worker writes a
reason in words for the failed stage: our own messages ("The file has no audio") as they
are, and for anything else "The _stage_ step failed. It is usually temporary, so try
again." (or "took too long", "the worker stopped"). The raw error goes to the worker log
and stays on the job in Bull Board.

## Known gaps

- With no worker running, meetings wait indefinitely, and the page does not say why.
- A recording that is cut short is processed without a warning.
- Two workers can both start a lost meeting over. Job ids are fixed, so the second does nothing,
  but there is no lock.
- Failure messages for analysis parts (summary, action items, decisions) are not shown;
  only "failed" and a Retry button are.
- Non-English quality (transcription accuracy, summaries from a small model) is not measured.
