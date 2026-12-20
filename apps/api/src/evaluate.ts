// Hit@5 and MRR of each way of searching, over the questions in evals/retrieval.jsonl.
// pnpm --filter @meetmind/api eval [-- --rerank]
import { createDb, sql } from '@meetmind/db';
import { loadEnv } from '@meetmind/shared/env';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { searchRepository } from './repositories/search.js';
import { parseFilters } from './services/filters.js';
import { queryEmbedder } from './services/query-embedding.js';
import { reranker } from './services/rerank.js';
import { firstCorrect, score } from './services/retrieval-metrics.js';

const line = z.object({
  question: z.string().min(1),
  meetings: z.array(z.uuid()).min(1),
  startMs: z.number(),
  endMs: z.number(),
});
const questions = readFileSync(new URL('../../../evals/retrieval.jsonl', import.meta.url), 'utf8')
  .trim()
  .split('\n')
  .map((text) => line.parse(JSON.parse(text)));

const args = process.argv.slice(2).filter((arg) => arg !== '--');
const { values } = parseArgs({ args, options: { rerank: { type: 'boolean', default: false } } });

const env = loadEnv();
const db = createDb(env.DATABASE_URL);
const embed = queryEmbedder(env.OLLAMA_URL);
// A run that fell back would be scored as something it is not.
const fail = (error: unknown) => {
  throw error;
};
const plain = searchRepository(db, embed);
const reranked = searchRepository(db, embed, {
  rerank: reranker(env.TRANSCRIBER_URL),
  onRerankError: fail,
});

const wanted = [...new Set(questions.flatMap((q) => q.meetings))];
const { rows } = await db.execute<{ workspaceId: string; id: string }>(
  sql`select distinct workspace_id as "workspaceId", meeting_id as id from retrieval_chunks
    where meeting_id in ${wanted}`,
);
// A missing meeting would look like a search that failed to find it.
if (rows.length !== wanted.length) {
  throw new Error(`${wanted.length - rows.length} of the meetings asked about are not indexed`);
}
const workspaceId = rows[0]!.workspaceId;
const people = await plain.people(workspaceId);

const search = (repo: typeof plain, mode: 'vector' | 'keyword' | 'hybrid') => async (q: string) =>
  (await repo.search(workspaceId, { q, mode, page: 1, limit: 20 }, fail)).items;
/** What the Ask page is given: any word may match, after filters read from the question. */
const ask = (repo: typeof plain) => (q: string) =>
  repo.across(workspaceId, q, parseFilters(q, people), fail);

const setups = {
  vector: search(plain, 'vector'),
  keyword: search(plain, 'keyword'),
  hybrid: search(plain, 'hybrid'),
  'Ask retrieval': ask(plain),
  ...(values.rerank && {
    'hybrid + rerank': search(reranked, 'hybrid'),
    'Ask retrieval + rerank': ask(reranked),
  }),
};

console.log(`${questions.length} questions\n`);
console.log('| Setup | Hit@5 | MRR |\n| --- | ---: | ---: |');
for (const [name, run] of Object.entries(setups)) {
  const ranks: number[] = [];
  for (const expected of questions) {
    ranks.push(firstCorrect(await run(expected.question), expected));
  }
  const { hitAt5, mrr } = score(ranks);
  console.log(`| ${name} | ${hitAt5.toFixed(2)} | ${mrr.toFixed(2)} |`);
}

await db.$client.end();
