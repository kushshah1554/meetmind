import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { PROBLEM_TYPE, problem, problemSchema } from '../problem.js';
import type { HealthRepository } from '../repositories/health.js';
import { checkReadiness } from '../services/readiness.js';

const state = z.enum(['up', 'down']);
const checks = z.object({ database: state, redis: state, storage: state });

export const healthRoutes: FastifyPluginAsyncZod<{ repo: HealthRepository }> = async (
  app,
  { repo },
) => {
  app.get(
    '/healthz',
    {
      schema: {
        tags: ['health'],
        summary: 'Process is alive',
        response: { 200: z.object({ status: z.literal('ok') }) },
      },
    },
    async () => ({ status: 'ok' as const }),
  );

  app.get(
    '/readyz',
    {
      schema: {
        tags: ['health'],
        summary: 'Database, Redis and storage are reachable',
        response: {
          200: z.object({ status: z.literal('ready'), checks }),
          503: problemSchema.extend({ checks }),
        },
      },
    },
    async (request, reply) => {
      const result = await checkReadiness(repo, (dependency, err) =>
        request.log.warn({ err, dependency }, 'readiness check failed'),
      );
      if (result.ready) return { status: 'ready' as const, checks: result.checks };
      return reply
        .code(503)
        .type(PROBLEM_TYPE)
        .send({ ...problem(request, 503, 'A dependency is unavailable'), checks: result.checks });
    },
  );
};
