// Every error the API returns is RFC 9457 application/problem+json.
import { STATUS_CODES } from 'node:http';
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { hasZodFastifySchemaValidationErrors } from 'fastify-type-provider-zod';
import { z } from 'zod';

export const PROBLEM_TYPE = 'application/problem+json';

export const problemSchema = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number(),
  detail: z.string().optional(),
  instance: z.string(),
  requestId: z.string(),
});

export function problem(request: FastifyRequest, status: number, detail?: string) {
  return {
    type: 'about:blank',
    title: STATUS_CODES[status] ?? 'Error',
    status,
    detail,
    instance: request.url.split('?')[0]!, // query strings can carry tokens
    requestId: request.id,
  };
}

/** Throw from a service; the error handler turns it into a problem+json response. */
export const httpError = (statusCode: number, message: string) =>
  Object.assign(new Error(message), { statusCode });

export function errorHandler(error: FastifyError, request: FastifyRequest, reply: FastifyReply) {
  const invalid = hasZodFastifySchemaValidationErrors(error);
  const status = invalid ? 400 : (error.statusCode ?? 500);
  if (status >= 500) request.log.error({ err: error }, 'request failed');

  // 5xx messages can contain queries, hosts or secrets, so clients never see them.
  const body = {
    ...problem(request, status, status < 500 ? error.message : undefined),
    ...(invalid && {
      errors: error.validation.map((v) => ({ path: v.instancePath, message: v.message })),
    }),
  };
  return reply.code(status).type(PROBLEM_TYPE).send(JSON.stringify(body));
}
