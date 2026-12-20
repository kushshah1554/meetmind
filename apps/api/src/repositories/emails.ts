import { desc, emailDrafts, eq, type createDb } from '@meetmind/db';
import type { EmailDraft } from '@meetmind/shared';
import { forWorkspace } from './scope.js';

type Ids = { workspaceId: string; meetingId: string };
type Row = typeof emailDrafts.$inferSelect;

const draft = ({ id, tone, subject, body, createdAt }: Row) => ({
  id,
  tone: tone as EmailDraft['tone'],
  subject,
  body,
  createdAt: createdAt.toISOString(),
});

export const emailRepository = (db: ReturnType<typeof createDb>) => ({
  async list({ workspaceId, meetingId }: Ids) {
    const rows = await db
      .select()
      .from(emailDrafts)
      .where(forWorkspace(workspaceId)(emailDrafts, eq(emailDrafts.meetingId, meetingId)))
      .orderBy(desc(emailDrafts.createdAt))
      .limit(20);
    return rows.map(draft);
  },

  /** The caller has checked that the meeting is the workspace's; the database does too. */
  async save(ids: Ids, email: Pick<EmailDraft, 'tone' | 'subject' | 'body'>) {
    const [row] = await db
      .insert(emailDrafts)
      .values({ ...ids, ...email })
      .returning();
    return draft(row!);
  },
});

export type EmailRepository = ReturnType<typeof emailRepository>;
