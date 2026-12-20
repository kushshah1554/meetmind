'use client';

import { trackerSchema, type TrackedItem } from '@meetmind/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { EmptyState } from '@/components/empty-state';
import { clock } from '@/components/evidence';
import { MomentPlayer } from '@/components/moment-player';
import { SampleMeeting } from '@/components/sample-meeting';
import { Button, buttonVariants } from '@/components/ui/button';
import { SkeletonList } from '@/components/ui/skeleton';
import { apiGet, apiSend, useMe } from '@/lib/api';
import { cn } from '@/lib/utils';

const selectClass = 'rounded-md border bg-background px-2 py-1';

export default function ActionItemsPage() {
  const [status, setStatus] = useState('open');
  const [mine, setMine] = useState(true);
  const [playing, setPlaying] = useState<{ id: string; clicks: number }>();
  const client = useQueryClient();
  const { data: me } = useMe();
  const viewer = me?.workspace.role === 'viewer';
  const query = `status=${status}&mine=${mine}`;
  const items = useQuery({
    queryKey: ['action-items', query],
    queryFn: () => apiGet(`/action-items?${query}`, trackerSchema),
  });
  const tick = useMutation({
    mutationFn: (item: TrackedItem) =>
      apiSend('PATCH', `/meetings/${item.meetingId}/action-items/${item.id}`, {
        status: item.status === 'done' ? 'open' : 'done',
      }),
    // The meeting page shows the same item.
    onSettled: (_data, _error, item) =>
      Promise.all(
        [['action-items'], ['transcript', item.meetingId]].map((queryKey) =>
          client.invalidateQueries({ queryKey }),
        ),
      ),
  });
  // The reader's own date, as YYYY-MM-DD: due today is not yet overdue.
  const today = new Date().toLocaleDateString('en-CA');

  return (
    <div className="max-w-3xl">
      <h1 className="mb-4 text-2xl font-semibold">Action items</h1>
      <div className="mb-4 flex flex-wrap items-center gap-3 text-sm">
        <select
          aria-label="Assigned to"
          className={selectClass}
          value={mine ? 'mine' : 'all'}
          onChange={(e) => setMine(e.target.value === 'mine')}
        >
          <option value="mine">Mine</option>
          <option value="all">Everyone&apos;s</option>
        </select>
        <select
          aria-label="Status"
          className={selectClass}
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="open">Open</option>
          <option value="done">Done</option>
          <option value="all">All</option>
        </select>
        <span className="flex-1" />
        <a
          className={buttonVariants({ variant: 'outline' })}
          href={`/api/action-items/export?format=csv&${query}`}
          download
        >
          Export CSV
        </a>
        <a
          className={buttonVariants({ variant: 'outline' })}
          href={`/api/action-items/export?format=ics&${query}`}
          download
        >
          Calendar (.ics)
        </a>
      </div>
      {items.isPending && <SkeletonList />}
      {items.isError && <p role="alert">Could not load the action items.</p>}
      {tick.isError && <p role="alert">{tick.error.message}</p>}
      {items.data?.items.length === 0 && (
        <EmptyState title="Nothing here" action={!mine && status === 'open' && <SampleMeeting />}>
          {mine
            ? `Items are yours when their owner is ${me?.user.name ?? 'your name'} or your first name. Try Everyone's.`
            : 'No action items match.'}
        </EmptyState>
      )}
      <ul className="space-y-2 text-sm">
        {items.data?.items.map((item) => {
          const done = item.status === 'done';
          const overdue = !done && !!item.dueDate && item.dueDate < today;
          return (
            <li key={item.id} className="space-y-2 rounded-md border px-3 py-2">
              <div className="flex items-start gap-3">
                <input
                  type="checkbox"
                  aria-label={`Done: ${item.task}`}
                  className="mt-1"
                  checked={done}
                  disabled={viewer || tick.isPending}
                  onChange={() => tick.mutate(item)}
                />
                <div>
                  <p className={cn(done && 'text-muted-foreground line-through')}>
                    <strong>{item.task}</strong>
                  </p>
                  <p className="text-muted-foreground">
                    {overdue && <strong className="mr-2 text-destructive">Overdue</strong>}
                    {[
                      item.owner ?? 'No owner',
                      item.dueDate && `due ${item.dueDate}`,
                      item.priority,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  <p className="text-muted-foreground">
                    <Link href={`/meetings/${item.meetingId}`} className="underline">
                      {item.meetingTitle}
                    </Link>
                    {item.timeMs !== null && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="ml-2"
                        aria-label={`Play from ${clock(item.timeMs)}`}
                        onClick={() =>
                          setPlaying((p) => ({ id: item.id, clicks: (p?.clicks ?? 0) + 1 }))
                        }
                      >
                        ▶ {clock(item.timeMs)}
                      </Button>
                    )}
                    {item.quote && <span className="ml-2">“{item.quote}”</span>}
                  </p>
                </div>
              </div>
              {playing?.id === item.id && item.timeMs !== null && (
                <MomentPlayer
                  key={playing.clicks}
                  meetingId={item.meetingId}
                  startMs={item.timeMs}
                />
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
