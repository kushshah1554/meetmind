'use client';

import type { transcriptViewSchema } from '@meetmind/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { z } from 'zod';
import { useConfirm } from '@/components/confirm';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Evidence } from './evidence';

type Item = z.infer<typeof transcriptViewSchema>['actionItems'][number];

/** Action items a person can tick off, correct and delete. */
export function ActionList({
  meetingId,
  items,
  names,
  seek,
}: {
  meetingId: string;
  items: Item[];
  names: Map<string, string>;
  seek: (ms: number) => void;
}) {
  const client = useQueryClient();
  const [editing, setEditing] = useState<string>();
  const [confirm, confirmation] = useConfirm();
  const url = (id: string) =>
    `/api/meetings/${encodeURIComponent(meetingId)}/action-items/${encodeURIComponent(id)}`;
  const change = useMutation({
    mutationFn: async ({ id, body }: { id: string; body?: object }) => {
      const response = await fetch(url(id), {
        method: body ? 'PATCH' : 'DELETE',
        ...(body && {
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      });
      if (!response.ok) throw new Error(`Could not save that (${response.status})`);
    },
    onSuccess: () => {
      setEditing(undefined);
      return client.invalidateQueries({ queryKey: ['transcript', meetingId] });
    },
  });

  return (
    <div className="space-y-2">
      <ul className="space-y-2 text-sm">
        {items.map((item) => {
          const owner =
            (item.ownerSpeakerId ? names.get(item.ownerSpeakerId) : item.ownerName) ?? '';
          const done = item.status === 'done';
          return (
            <li key={item.id} className="rounded-md border px-3 py-2">
              {editing === item.id ? (
                <form
                  className="flex flex-wrap items-center gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const form = new FormData(event.currentTarget);
                    change.mutate({
                      id: item.id,
                      body: {
                        task: String(form.get('task')),
                        owner: String(form.get('owner')),
                        dueDate: String(form.get('dueDate')) || null,
                      },
                    });
                  }}
                >
                  <Input
                    name="task"
                    aria-label="Task"
                    defaultValue={item.task}
                    required
                    className="min-w-60 flex-1"
                  />
                  <Input
                    name="owner"
                    aria-label="Owner"
                    placeholder="Owner"
                    defaultValue={owner}
                    maxLength={80}
                    className="w-40"
                  />
                  <Input
                    name="dueDate"
                    type="date"
                    aria-label="Due date"
                    defaultValue={item.dueDate ?? ''}
                    className="w-40"
                  />
                  <Button type="submit" disabled={change.isPending}>
                    Save
                  </Button>
                  <Button type="button" variant="outline" onClick={() => setEditing(undefined)}>
                    Cancel
                  </Button>
                </form>
              ) : (
                <div className="flex items-start gap-3">
                  <input
                    type="checkbox"
                    aria-label={`Done: ${item.task}`}
                    className="mt-1"
                    checked={done}
                    onChange={() =>
                      change.mutate({ id: item.id, body: { status: done ? 'open' : 'done' } })
                    }
                  />
                  <div className="flex-1">
                    <p className={done ? 'text-muted-foreground line-through' : undefined}>
                      <strong>{item.task}</strong>
                      <span className="ml-2 text-muted-foreground">
                        {[owner || 'No owner', item.dueDate && `due ${item.dueDate}`, item.priority]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </p>
                    <Evidence item={item} seek={seek} />
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setEditing(item.id)}
                  >
                    Edit
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={change.isPending}
                    onClick={() =>
                      confirm({
                        title: 'Delete this action item?',
                        description: `“${item.task}” is removed from the meeting. This cannot be undone.`,
                        action: 'Delete',
                        onConfirm: () => change.mutate({ id: item.id }),
                      })
                    }
                  >
                    Delete
                  </Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {confirmation}
      {change.isError && (
        <p role="alert" className="text-sm text-destructive">
          {change.error.message}
        </p>
      )}
    </div>
  );
}
