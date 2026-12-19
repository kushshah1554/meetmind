import { EMBED_MODEL } from '@meetmind/shared';

/** The vector of a search query, or a throw if Ollama cannot give one in time. */
export const queryEmbedder = (ollamaUrl: string) => async (query: string) => {
  const response = await fetch(`${ollamaUrl.replace(/\/$/, '')}/api/embed`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    // nomic-embed-text needs the task named; documents were stored with `search_document: `.
    body: JSON.stringify({ model: EMBED_MODEL, input: `search_query: ${query}` }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Ollama answered ${response.status}`);
  const { embeddings } = (await response.json()) as { embeddings?: number[][] };
  if (!embeddings?.[0]) throw new Error('Ollama sent no vector');
  return embeddings[0];
};
