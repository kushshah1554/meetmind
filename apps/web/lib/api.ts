import { meSchema } from '@meetmind/shared';
import { useQuery } from '@tanstack/react-query';
import type { z } from 'zod';

/** GET through the /api proxy, checked against the same schema the API serialises with. */
export async function apiGet<T extends z.ZodType>(path: string, schema: T): Promise<z.infer<T>> {
  const response = await fetch(`/api${path}`);
  if (response.status === 401) window.location.assign('/login');
  if (!response.ok) throw new Error(`GET ${path} failed with ${response.status}`);
  return schema.parse(await response.json());
}

export const useMe = () => useQuery({ queryKey: ['me'], queryFn: () => apiGet('/me', meSchema) });

/** A change through the /api proxy; the problem's own words if it is refused. */
export async function apiSend(method: 'POST' | 'PATCH' | 'DELETE', path: string, body?: object) {
  const response = await fetch(`/api${path}`, {
    method,
    ...(body && {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  });
  if (!response.ok) {
    const problem = (await response.json().catch(() => ({}))) as { detail?: string };
    throw new Error(problem.detail ?? `The request failed (${response.status})`);
  }
  return response;
}
