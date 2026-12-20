// Latency of search and Q&A, with and without the cache and the reranker.
// pnpm --filter @meetmind/api bench [-- --answers 5]
import { createDb, sql } from '@meetmind/db';
import { llmFromEnv } from '@meetmind/llm';
import { loadEnv } from '@meetmind/shared/env';
import { Redis } from 'ioredis';
import { parseArgs } from 'node:util';
import { searchRepository, type SearchRepository } from './repositories/search.js';
import { answerService } from './services/answer.js';
import { redisCache } from './services/cache.js';
import { parseFilters } from './services/filters.js';
import { queryEmbedder } from './services/query-embedding.js';
import { reranker } from './services/rerank.js';

const QUESTIONS = [
  'What was decided?',
  'What are the next steps?',
  'Who is responsible for the follow-up?',
  'What was said about money?',
  'When is the deadline?',
  'What problems were raised?',
  'What was said about salary?',
  'Which dates were mentioned?',
  'What did people agree on?',
  'What is still unclear?',
];
const ROUNDS = 3;

const args = process.argv.slice(2).filter((arg) => arg !== '--');
const { values } = parseArgs({ args, options: { answers: { type: 'string', default: '0' } } });
const answersWanted = Number(values.answers);

const env = loadEnv();
const db = createDb(env.DATABASE_URL);
const redis = new Redis(env.REDIS_URL);
const cache = redisCache(redis);
const answers = answerService(llmFromEnv(env, db));
// A run that fell back would be measured as something it is not.
const fail = (error: unknown) => {
  throw error;
};
const url = env.OLLAMA_URL;
const configs = {
  baseline: searchRepository(db, queryEmbedder(url)),
  'cache (repeat)': searchRepository(db, queryEmbedder(url, cache), { cache }),
  rerank: searchRepository(db, queryEmbedder(url), {
    rerank: reranker(env.TRANSCRIBER_URL),
    onRerankError: fail,
  }),
};

const { rows } = await db.execute<{ id: string; chunks: number }>(
  sql`select workspace_id as id, count(*)::int as chunks from retrieval_chunks
    group by 1 order by 2 desc limit 1`,
);
if (!rows[0]) throw new Error('Nothing is indexed yet');
const { id: workspaceId, chunks } = rows[0];

const search = (repo: SearchRepository, q: string) =>
  repo.search(workspaceId, { q, mode: 'hybrid', page: 1, limit: 20 }, fail);
const retrieve = async (repo: SearchRepository, q: string) =>
  repo.across(workspaceId, q, parseFilters(q, await repo.people(workspaceId)), fail);

async function time(run: () => Promise<unknown>) {
  const start = performance.now();
  await run();
  return performance.now() - start;
}
/** Nearest rank: the slowest of the fastest `p` percent. */
const percentile = (ms: number[], p: number) =>
  Math.round([...ms].sort((a, b) => a - b)[Math.ceil((p / 100) * ms.length) - 1]!);
const row = (what: string, name: string, ms: number[]) =>
  console.log(
    `| ${what} | ${name} | ${ms.length} | ${percentile(ms, 50)} | ${percentile(ms, 95)} |`,
  );

console.log(`${chunks} chunks indexed\n`);
console.log('| What | Setup | Runs | p50 ms | p95 ms |\n| --- | --- | --- | --- | --- |');
for (const [name, repo] of Object.entries(configs)) {
  // Loading a model is not what is being measured.
  await retrieve(repo, 'warm up');
  for (const [what, run] of [
    ['Search', search],
    ['Q&A retrieval', retrieve],
  ] as const) {
    const ms: number[] = [];
    for (let round = 0; round < ROUNDS; round++) {
      for (const q of QUESTIONS) {
        if (name.startsWith('cache')) await run(repo, q);
        ms.push(await time(() => run(repo, q)));
      }
    }
    row(what, name, ms);
  }
}

if (answersWanted) {
  for (const name of ['baseline', 'rerank'] as const) {
    const ms: number[] = [];
    for (const question of QUESTIONS.slice(0, answersWanted)) {
      const took = await time(async () => {
        const excerpts = await retrieve(configs[name], question);
        const signal = AbortSignal.timeout(600_000);
        for await (const event of answers.answer({ workspaceId, question }, excerpts, signal)) {
          void event;
        }
      }).catch((error) => console.error(`${name}: "${question}" failed: ${error.message}`));
      if (took) ms.push(took);
    }
    if (ms.length) row('Q&A full answer', name, ms);
  }
}

redis.disconnect();
await db.$client.end();
