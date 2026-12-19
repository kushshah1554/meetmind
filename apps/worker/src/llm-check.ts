// `pnpm llm:check`: one fixed prompt through the configured provider, then the logged rows.
import { asc, createDb, desc, llmCalls, workspaces } from '@meetmind/db';
import { loadEnv } from '@meetmind/shared/env';
import { z } from 'zod';
import { llmFromEnv } from '@meetmind/llm';

const env = loadEnv();
const db = createDb(env.DATABASE_URL);
const [workspace] = await db.select().from(workspaces).orderBy(asc(workspaces.createdAt)).limit(1);
if (!workspace) throw new Error('Sign up once first, so there is a workspace to log against');

const llm = llmFromEnv(env, db);
const call = {
  workspaceId: workspace.id,
  promptVersion: 'check-1',
  system: 'You read meeting transcripts. Use only what they say.',
  prompt: '[00:00:05] Priya: Sam, please send the budget report by Friday.',
};
console.log(`asking ${env.LLM.extract.provider}…`);
const { data } = await llm.generateStructured('extract', {
  ...call,
  schema: z.object({ owner: z.string(), task: z.string(), due: z.string().nullable() }),
});
console.log('structured:', data);
process.stdout.write('streamed: ');
for await (const delta of llm.streamText('extract', {
  ...call,
  system: `${call.system} Answer in one sentence.`,
})) {
  process.stdout.write(delta);
}
console.log('\n\nlatest llm_calls:');
const rows = await db.select().from(llmCalls).orderBy(desc(llmCalls.createdAt)).limit(2);
console.table(
  rows.map(({ provider, model, inputTokens, outputTokens, latencyMs, success }) => ({
    provider,
    model,
    inputTokens,
    outputTokens,
    latencyMs,
    success,
  })),
);
await db.$client.end();
