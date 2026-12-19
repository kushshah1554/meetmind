// Embeds every ready meeting: for ones processed before this stage existed, and after
// changing the embedding model.
import { createDb, eq, meetings } from '@meetmind/db';
import { loadEnv } from '@meetmind/shared/env';
import { embedStage } from './embed.js';
import { ollamaEmbedder } from './llm-providers.js';

const env = loadEnv();
const db = createDb(env.DATABASE_URL);
const embed = embedStage({ db, embed: ollamaEmbedder(env.OLLAMA_URL) });
const unused = { done: {}, save: async () => {} };

const ready = await db.select().from(meetings).where(eq(meetings.status, 'ready'));
for (const { id, workspaceId, title } of ready) {
  await embed({ meetingId: id, workspaceId }, new AbortController().signal, unused);
  console.log(`embedded ${title} (${id})`);
}
await db.$client.end();
