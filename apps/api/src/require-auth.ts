import { WORKSPACE_COOKIE } from '@meetmind/shared';
import { fromNodeHeaders } from 'better-auth/node';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Auth } from './auth.js';
import { httpError, PROBLEM_TYPE, problem } from './problem.js';
import type { WorkspaceRepository } from './repositories/workspaces.js';

declare module 'fastify' {
  interface FastifyRequest {
    // Set by requireAuth; only read these on routes that use it.
    user: { id: string; name: string; email: string };
    workspaceId: string;
    workspace: Awaited<ReturnType<WorkspaceRepository['membershipsFor']>>['current'];
    workspaces: Awaited<ReturnType<WorkspaceRepository['membershipsFor']>>['all'];
  }
}

export const requireAuth =
  (auth: Auth, workspaces: WorkspaceRepository) =>
  async (request: FastifyRequest, reply: FastifyReply) => {
    const session = await auth.api.getSession({ headers: fromNodeHeaders(request.headers) });
    if (!session) {
      return reply
        .code(401)
        .type(PROBLEM_TYPE)
        .send(JSON.stringify(problem(request, 401, 'Sign in to continue')));
    }
    request.user = session.user;
    const preferred = new RegExp(`(?:^|;\\s*)${WORKSPACE_COOKIE}=([^;]*)`).exec(
      request.headers.cookie ?? '',
    )?.[1];
    const { current, all } = await workspaces.membershipsFor(session.user, preferred);
    request.workspace = current;
    request.workspaces = all;
    request.workspaceId = request.workspace.id;
  };

/**
 * For a route's `config.rateLimit`: counts per signed-in user instead of per address. The limit
 * then has to run after requireAuth, which sets the user.
 */
export const perUser = {
  hook: 'preHandler' as const,
  keyGenerator: (request: FastifyRequest) => request.user.id,
};

// Both run after requireAuth.
export const requireWriter = async (request: FastifyRequest) => {
  if (request.workspace.role === 'viewer') throw httpError(403, 'Viewers cannot make changes');
};
export const requireOwner = async (request: FastifyRequest) => {
  if (request.workspace.role !== 'owner') throw httpError(403, 'Only an owner can do this');
};
