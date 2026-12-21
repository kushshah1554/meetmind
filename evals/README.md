# Evals

`pnpm eval` measures each AI step on real, public meetings and writes the numbers to
`evals/results/<date>.json` and `.md`. Retrieval (search and Q&A) has its own eval from Day 28:
`pnpm --filter @meetmind/api eval`.

```bash
pnpm eval                          # everything, with the LLM from your .env (slow on a CPU model)
LLM_PROVIDER=groq pnpm eval        # the analysis on Groq, as it would be deployed
pnpm eval -- --only transcription  # or: --only analysis
```

It needs Docker's Postgres and Ollama running (the analysis uses a throwaway database,
`meetmind_eval`, and the embedding model), `ffmpeg` and `uv`, about 1 GB of disk for the data, and
`GROQ_API_KEY`, which runs the judge and the Groq transcription row. Only public AMI text and audio
are sent anywhere.

## Data

The [AMI Meeting Corpus](https://groups.inf.ed.ac.uk/ami/corpus/) (CC BY 4.0): English meetings
of four people, recorded in rooms, with transcripts and summaries written by people. Ten
meetings are listed in `ami.json`; three are marked `heldout`: **do not tune prompts on them**.
Everything downloaded goes to `evals/data/` (git-ignored).

## Transcription

- **Audio:** the first 10 minutes of 5 meetings (50 minutes, 6,617 reference words). AMI's
  audio on its own server was unavailable, so the headset recordings come from the corpus's
  Hugging Face copy (`edinburghcstr/ami`, `ihm`, test split), where they are cut into
  one segment per utterance. They are put back on one timeline and mixed, so people talk over
  each other as they do in a recording of a room.
- **Reference:** every word of those segments, in the order it was said.
- **Models:** Whisper `base` and `small` with `faster-whisper` on this machine's CPU (int8, the
  service's settings), and Groq `whisper-large-v3-turbo`.
- **Score:** word error rate from `jiwer` over all words, after both sides go through Whisper's
  English text normalizer (so "25" and "twenty five" agree, and "um" is ignored).
  RTF is processing time divided by audio time. Groq's includes the network and the queue, so it
  is not comparable with the CPU rows.

## Action items and summaries

The real `analyze` stage runs on the **human transcripts**, so a transcription mistake cannot
lower these scores. Its output is compared with what the AMI annotators wrote for the whole
meeting: the _actions_ list and the _abstract_.

- **Action items:** a judge model says which extracted items are the same commitment as which
  reference ones. Precision is the share of extracted items that match; recall the share of
  reference actions that were found. Only items the grounding check verified are counted, as
  those are what a person sees.
- **Summaries:** the judge grades each summary from 1 to 5 for _coverage_, _accuracy_ and
  _brevity_ against the human abstract.
- **Judge:** `openai/gpt-oss-120b` on Groq (`EVAL_JUDGE_MODEL` changes it), chosen to be a different
  family from the local Qwen model being judged. Groq allows 100 calls a day per model, so a full
  run (3 calls per meeting) uses about a third of a day's calls.
- **Retries:** a part that fails (a rate limit, invalid JSON) is run again, like the Retry
  button. A meeting whose parts still fail after 10 retries stops the run. A part that never ran
  would otherwise be scored as a model that found nothing.

### How far to trust these

- AMI's action lists are short and group-level ("the industrial designer will work on the
  working design"). A real action item the annotator left out counts as a wrong one, so
  **precision is understated**. Recall is the sturdier number.
- The summary judge compares with one person's abstract, and "accuracy" is agreement with that
  abstract, not with the transcript. A judge model is not a person: that is what
  `manual-scores.json` is for. Score the summaries yourself first (see
  `manual-scores.example.json`), then run again: the table then shows how far the judge is
  from you. Until then it says "not measured yet".
- Ten meetings is a small sample. A difference of a few points is noise.

## Running the analysis eval

Use the GPU Ollama setup (`docker-compose.gpu.yml`): ten meetings take about 25 minutes. Run
`LLM_PROVIDER=ollama pnpm eval --only analysis` (set `LLM_PROVIDER` in front, or `.env` decides).
Finished meetings are cached in `evals/data/out/` under a fingerprint of the prompts and analysis
code, so an interrupted run carries on and a changed prompt regenerates. The Groq judge is limited
to 100 calls a day, so a full run is about a third of a day's calls. Prompt experiments are
recorded in `CHANGELOG.md`.

Transcription results are real: see the latest file in `results/`.
