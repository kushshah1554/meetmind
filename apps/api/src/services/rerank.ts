export type Rerank = (query: string, documents: string[]) => Promise<number[]>;

/** A score for how well each document answers the query, from the Python service. */
export const reranker =
  (url: string): Rerank =>
  async (query, documents) => {
    const response = await fetch(`${url.replace(/\/$/, '')}/rerank`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        query: query.slice(0, 1000),
        documents: documents.map((text) => text.slice(0, 8000)),
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`The reranker answered ${response.status}`);
    const { scores } = (await response.json()) as { scores?: number[] };
    if (scores?.length !== documents.length) throw new Error('The reranker sent no scores');
    return scores;
  };
