import { and, asc, desc, eq, qaMessages, qaThreads, sql, type createDb } from '@meetmind/db';
import type { AskEvent } from '@meetmind/shared';
import { forWorkspace } from './scope.js';

type Owner = { workspaceId: string; userId: string };
export type Sources = Extract<AskEvent, { type: 'sources' }>['sources'];

/** Saved conversations. Each belongs to one person, inside one workspace. */
export const qaRepository = (db: ReturnType<typeof createDb>) => {
  const owned = ({ workspaceId, userId }: Owner) =>
    forWorkspace(workspaceId)(qaThreads, eq(qaThreads.userId, userId));

  return {
    list: (owner: Owner) =>
      db
        .select({
          id: qaThreads.id,
          title: sql<string>`(select content from ${qaMessages}
            where ${qaMessages.threadId} = ${qaThreads}.id and ${qaMessages.role} = 'user'
            order by ${qaMessages.createdAt} limit 1)`,
        })
        .from(qaThreads)
        .where(owned(owner))
        .orderBy(desc(qaThreads.createdAt))
        .limit(30),

    /** The messages of a thread, oldest first, or undefined if this person has no such one. */
    async messages(owner: Owner, threadId: string) {
      const [thread] = await db
        .select({ id: qaThreads.id })
        .from(qaThreads)
        .where(and(owned(owner), eq(qaThreads.id, threadId)));
      if (!thread) return;
      return db
        .select({
          role: qaMessages.role,
          content: qaMessages.content,
          citations: qaMessages.citations,
        })
        .from(qaMessages)
        .where(forWorkspace(owner.workspaceId)(qaMessages, eq(qaMessages.threadId, threadId)))
        .orderBy(asc(qaMessages.createdAt));
    },

    /** Saves a question with its answer, starting a thread if there is none yet. */
    save: (
      { workspaceId, userId }: Owner,
      exchange: {
        threadId?: string;
        question: string;
        askedAt: Date;
        answer: string;
        sources: Sources;
      },
    ) =>
      db.transaction(async (tx) => {
        const threadId =
          exchange.threadId ??
          (await tx.insert(qaThreads).values({ workspaceId, userId }).returning())[0]!.id;
        await tx.insert(qaMessages).values([
          {
            workspaceId,
            threadId,
            role: 'user',
            content: exchange.question,
            createdAt: exchange.askedAt,
          },
          {
            workspaceId,
            threadId,
            role: 'assistant',
            content: exchange.answer,
            citations: exchange.sources,
          },
        ]);
        return threadId;
      }),
  };
};

export type QaRepository = ReturnType<typeof qaRepository>;
