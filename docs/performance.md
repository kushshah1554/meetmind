# Search and Q&A latency

Measured in December 2026 with `pnpm --filter @meetmind/api bench -- --answers 3` on a
development laptop (20 threads, 8 GB RAM, no GPU, already swapping), with 31 indexed chunks,
10 questions run 3 times each.

| What          | Setup          | Runs | p50 ms | p95 ms |
| ------------- | -------------- | ---- | -----: | -----: |
| Search        | baseline       | 30   |     27 |     32 |
| Q&A retrieval | baseline       | 30   |     23 |     32 |
| Search        | cache (repeat) | 30   |      4 |      5 |
| Q&A retrieval | cache (repeat) | 30   |      1 |      2 |
| Search        | rerank         | 30   |   3355 |   4300 |
| Q&A retrieval | rerank         | 30   |   3469 |   4371 |

Full answers (retrieval plus `qwen3:4b`): all 3 baseline runs passed the 10 minute limit, so
there is no p50 or p95. With the reranker they were not measured: the run was stopped first.
The reranker model was loaded during the baseline runs, which may have slowed the answers.

- The cache only helps a repeated query, within 30 seconds for results.
- The reranker adds about 3.4 s to a search. It finds better results (see Retrieval quality in
  the README), but it is off by default (`RERANK=false`) because of that delay.
- 31 chunks is very small: the database times will not hold for a large workspace.
