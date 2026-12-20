import {
  desc,
  eq,
  memberships,
  shareLinks,
  sql,
  users,
  workspaceInvites,
  type createDb,
} from '@meetmind/db';
import { forWorkspace } from './scope.js';

type Role = (typeof memberships.$inferSelect)['role'];
type Ids = { workspaceId: string; meetingId: string };
const live = (table: typeof shareLinks | typeof workspaceInvites) =>
  sql`${table.expiresAt} > now()`;

export const sharingRepository = (db: ReturnType<typeof createDb>) => {
  const member = (workspaceId: string, userId: string) =>
    forWorkspace(workspaceId)(memberships, eq(memberships.userId, userId));

  return {
    members: (workspaceId: string) =>
      db
        .select({ userId: users.id, name: users.name, email: users.email, role: memberships.role })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(forWorkspace(workspaceId)(memberships))
        .orderBy(memberships.createdAt),

    async setRole(workspaceId: string, userId: string, role: Role) {
      const rows = await db
        .update(memberships)
        .set({ role })
        .where(member(workspaceId, userId))
        .returning();
      return rows.length > 0;
    },

    async removeMember(workspaceId: string, userId: string) {
      const rows = await db.delete(memberships).where(member(workspaceId, userId)).returning();
      return rows.length > 0;
    },

    createInvite: (invite: typeof workspaceInvites.$inferInsert) =>
      db.insert(workspaceInvites).values(invite),

    revokeInvites: (workspaceId: string) =>
      db.delete(workspaceInvites).where(forWorkspace(workspaceId)(workspaceInvites)),

    /** The workspace joined, or undefined. The token, not a workspace, is what is known here. */
    accept: (tokenHash: string, userId: string) =>
      db.transaction(async (tx) => {
        const [invite] = await tx
          .select()
          .from(workspaceInvites)
          .where(sql`${eq(workspaceInvites.tokenHash, tokenHash)} and ${live(workspaceInvites)}`)
          // Two people clicking at once: the second finds it gone.
          .for('update');
        if (!invite) return;
        const joined = await tx
          .insert(memberships)
          .values({ userId, workspaceId: invite.workspaceId, role: invite.role })
          .onConflictDoNothing()
          .returning();
        // A member who opens a link keeps their role, and the link stays for someone else.
        if (joined.length) {
          await tx
            .delete(workspaceInvites)
            .where(
              forWorkspace(invite.workspaceId)(
                workspaceInvites,
                eq(workspaceInvites.id, invite.id),
              ),
            );
        }
        return invite.workspaceId;
      }),

    async createShare(share: typeof shareLinks.$inferInsert) {
      const [row] = await db.insert(shareLinks).values(share).returning();
      return row!;
    },

    listShares: ({ workspaceId, meetingId }: Ids) =>
      db
        .select()
        .from(shareLinks)
        .where(
          forWorkspace(workspaceId)(
            shareLinks,
            eq(shareLinks.meetingId, meetingId),
            live(shareLinks),
          ),
        )
        .orderBy(desc(shareLinks.createdAt)),

    async revokeShare({ workspaceId, meetingId }: Ids, shareId: string) {
      const rows = await db
        .delete(shareLinks)
        .where(
          forWorkspace(workspaceId)(
            shareLinks,
            eq(shareLinks.meetingId, meetingId),
            eq(shareLinks.id, shareId),
          ),
        )
        .returning();
      return rows.length > 0;
    },

    /** By token alone: it is what says which workspace and meeting may be read. */
    async findShare(tokenHash: string) {
      const [row] = await db
        .select()
        .from(shareLinks)
        .where(sql`${eq(shareLinks.tokenHash, tokenHash)} and ${live(shareLinks)}`);
      return row;
    },
  };
};

export type SharingRepository = ReturnType<typeof sharingRepository>;
