import { fromNodeHeaders } from 'better-auth/node';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Auth } from './auth.js';
import { PROBLEM_TYPE, problem } from './problem.js';
import type { WorkspaceRepository } from './repositories/workspaces.js';

declare module 'fastify' {
  interface FastifyRequest {
    // Set by requireAuth; only read these on routes that use it.
    user: { id: string; name: string; email: string };
    workspaceId: string;
    workspace: Awaited<ReturnType<WorkspaceRepository['membershipFor']>>;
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
    request.workspace = await workspaces.membershipFor(session.user);
    request.workspaceId = request.workspace.id;
  };
