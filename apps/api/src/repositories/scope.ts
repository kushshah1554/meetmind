import { and, eq, type AnyColumn, type SQL } from '@meetmind/db';

/**
 * The tenant filter. Every repository query on a workspace's data is built with it, so that
 * no condition can be written without the workspace.
 */
export const forWorkspace =
  (workspaceId: string) =>
  (table: { workspaceId: AnyColumn }, ...conditions: (SQL | undefined)[]) =>
    and(eq(table.workspaceId, workspaceId), ...conditions)!;
