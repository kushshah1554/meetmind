# Eval changelog

Each experiment changes one thing and reruns the 7 dev meetings. The 3 held-out meetings (ES2014b,
IS1009b, TS3003b) are run once at the end and never used to tune. System: local `qwen3:4b` for
every analysis step. Judge: `qwen/qwen3.8-27b` until its 100-calls-a-day limit ran out, then
`openai/gpt-oss-120b`; numbers from different judges are not compared with each other.

Noise: rerunning the same prompt moved the "backed by their quote" rate by about 3 points, and one
judge-scored summary can move a point between runs. Treat anything smaller as no change.

## Baseline (dev, Qwen judge)

Summary coverage / accuracy / brevity 2 / 1.29 / 2.29 (1 to 5). 43 action items, 74.4% backed by
their quote. 2 of 7 summaries failed completely (ES2004c, TS3003a) after 3 retries. Precision and
recall against AMI's reference actions are 0: AMI's reference lists are short and group-level, so
the matches are too few to measure improvement with (the held-out run found some).

## 1. Limit the map output in the schema (kept)

The model copied the transcript line by line as "key points" until the answer hit the 2,000-token
cap and was cut off, and retrying at temperature 0 gave the identical failure. The prompt already
said "at most 6"; the schema now says it too (`maxItems` 6 / 4 / 3).

- Failed summaries 2 of 7 to 0 of 7; retried parts 6 to 0.
- ES2004c 514 s to 139 s, TS3003a 347 s to 60 s.
- Summary scores: brevity 2.29 to 3, coverage and accuracy unchanged.

## 2. Action-item prompt v2 (rejected)

Asked that the quote itself say what is to be done, and excluded things done during the meeting.
"Backed by their quote": 71.4% (v1 outputs) to 75.5%, but a rerun of the same prompt gave 72.5%, and
the count of unsupported items stayed at 13. Inside the noise, so v1 stays. It did find more backed
items (about 7 to 10 more), which is a lead, not a result, since it was noticed after the fact.

## 4. Action-item prompt v2, role wording (rejected)

Said that work assigned to a role after the meeting counts (role as owner) and that work done during
the meeting does not. Judge gpt-oss-120b, compared with the v1 outputs of the final run:

|                   | Items | Backed by quote | Rate  | Unsupported |
| ----------------- | ----- | --------------- | ----- | ----------- |
| v1                | 42    | 17              | 40.5% | 25          |
| v2 (role wording) | 56    | 21              | 37.5% | 35          |

More items, but the extra ones were mostly unsupported, so the rate fell and unsupported items rose
by 10. Precision 0% to 3.6% and recall 0% to 18.2% come from two matches in one meeting (IS1009a),
too few to count. v1 stays.

## 3. Summary prompt v2: stop repeating the instruction (kept)

v1 said "2 to 3 sentences a busy colleague could read instead of attending", and the model wrote
"A busy colleague could read this in 2-3 sentences:" as the summary. v2 asks for what the meeting
was about and what came out of it.

- Summaries repeating four words of the old instruction: 2 of 7 to 0 of 7 (6 of 21 across three
  earlier runs of v1 outputs).
- Judge scores (gpt-oss-120b, 6 meetings both runs): coverage 2 to 2, accuracy 1.5 to 1.83,
  brevity 2.33 to 2. The changes are within one point of noise, so the claim is the leak, not
  better scores.

## Final run (judge: gpt-oss-120b)

| Meetings | N   | Precision | Recall | Coverage | Accuracy | Brevity | Backed by quote |
| -------- | --- | --------- | ------ | -------- | -------- | ------- | --------------- |
| dev      | 7   | 0%        | 0%     | 2.14     | 1.43     | 2.14    | 40.5%           |
| held out | 3   | 18.8%     | 75.0%  | 2        | 1.33     | 2       | 31.3%           |

The stricter judge puts the backed rate far below the Qwen judge's 70% to 75%, so those rates are
not comparable. The held-out meetings were first run after all three experiments; there is no
before-and-after for them.

## 5. A second look at each action item (kept)

Each merged item is shown again with the lines around it, and the extraction model says whether
someone took the work on (`action-check.v1`). Refused items are saved as unverified, not shown.
Measured on the 74 cached v1 items of all 10 meetings; gpt-oss-120b, given the same context, said
which are real. Its rules are worded much like the checker's and it is a sibling of gpt-oss-20b, so
the Groq figure is flattering. No person labelled these.

| Checker            | Shown | Real | Share real | Real ones lost | Held out: real of shown |
| ------------------ | ----- | ---- | ---------- | -------------- | ----------------------- |
| none               | 74    | 32   | 43%        | 0              | 13 of 32                |
| qwen3:4b (local)   | 54    | 28   | 52%        | 4              | 10 of 16                |
| gpt-oss-20b (Groq) | 26    | 25   | 96%        | 7              | 10 of 10                |

The items were all extracted by qwen3:4b: what gpt-oss-20b extracts itself was not measured. The
schema asks for one verdict per item: without that gpt-oss-20b skipped 8 of the 74.

## 6. At most 8 topics in the summary schema (kept)

The prompt said 3 to 8; 8 of 10 cached summaries had more, up to 23. Side by side on the 7 dev
meetings, each pair judged twice with the order swapped (1 to 10): brevity 4.3 to 5.1, coverage 3.5
to 3.3, accuracy 3.1 to 3.1; new one better 6 times, old one 2, tie 6. Accuracy is still low.

## 7. Questions about tasks also read the transcript (kept)

"What are the tasks..." searched only extracted items. For AMI's 15 reference actions, the right
meeting was among the sources 10 times before and 15 after (up to 6 more sources are read).

## 8. Tried and not kept

- Whisper large-v3 on Groq: 16.2% word errors against 15.8% for turbo.
- Search chunks of 150 to 250 tokens instead of 300 to 500: right meeting first for 39% of 125
  questions against 36%. Too small a gain for embedding every meeting again.

## Next

Summary accuracy is the weakest score. Try a larger local model, or the Groq models, on this harness.
