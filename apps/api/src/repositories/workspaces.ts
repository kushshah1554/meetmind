import { memberships, workspaces, type createDb } from '@meetmind/db';

type User = { id: string; name: string };

export const workspaceRepository = (db: ReturnType<typeof createDb>) => {
  const find = (userId: string) =>
    db.query.memberships.findFirst({
      where: (m, { eq }) => eq(m.userId, userId),
      orderBy: (m, { asc }) => asc(m.createdAt),
    });

  // The personal workspace reuses the user's id, so running this twice cannot create two.
  const ensurePersonal = async (user: User) => {
    await db.transaction(async (tx) => {
      await tx
        .insert(workspaces)
        .values({ id: user.id, name: `${user.name}'s workspace` })
        .onConflictDoNothing();
      await tx
        .insert(memberships)
        .values({ userId: user.id, workspaceId: user.id, role: 'owner' })
        .onConflictDoNothing();
    });
  };

  return {
    ensurePersonal,
    /** The user's oldest membership; repairs a user whose signup hook never ran. */
    async membershipFor(user: User) {
      let membership = await find(user.id);
      if (!membership) {
        await ensurePersonal(user);
        membership = (await find(user.id))!;
      }
      const workspace = await db.query.workspaces.findFirst({
        where: (w, { eq }) => eq(w.id, membership.workspaceId),
      });
      return { id: membership.workspaceId, name: workspace!.name, role: membership.role };
    },
  };
};

export type WorkspaceRepository = ReturnType<typeof workspaceRepository>;
