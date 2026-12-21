import { asc, eq, memberships, workspaces, type createDb } from '@meetmind/db';

type User = { id: string; name: string };

export const workspaceRepository = (db: ReturnType<typeof createDb>) => {
  const listFor = (userId: string) =>
    db
      .select({
        id: workspaces.id,
        name: workspaces.name,
        role: memberships.role,
        audioRetentionDays: workspaces.audioRetentionDays,
      })
      .from(memberships)
      .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
      .where(eq(memberships.userId, userId))
      .orderBy(asc(memberships.createdAt));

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
    setRetention: (workspaceId: string, audioRetentionDays: number | null) =>
      db.update(workspaces).set({ audioRetentionDays }).where(eq(workspaces.id, workspaceId)),
    /**
     * The user's workspaces and the one to act in: `preferred` if they belong to it, else the
     * oldest. Also repairs a user whose signup hook never ran.
     */
    async membershipsFor(user: User, preferred?: string) {
      let all = await listFor(user.id);
      if (!all.length) {
        await ensurePersonal(user);
        all = await listFor(user.id);
      }
      return { current: all.find((w) => w.id === preferred) ?? all[0]!, all };
    },
  };
};

export type WorkspaceRepository = ReturnType<typeof workspaceRepository>;
