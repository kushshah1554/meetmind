'use client';

import { meetingListSchema } from '@meetmind/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { EmptyState } from '@/components/empty-state';
import { Button } from '@/components/ui/button';
import { UploadForm } from '@/components/upload-form';
import { apiGet } from '@/lib/api';

// 3723000 -> "1:02:03"
const clock = (ms: number) =>
  new Date(ms)
    .toISOString()
    .slice(11, 19)
    .replace(/^00:0?|^0/, '');

export default function MeetingsPage() {
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ['meetings'],
    queryFn: () => apiGet('/meetings', meetingListSchema),
  });

  return (
    <>
      <h1 className="mb-4 text-2xl font-semibold">Meetings</h1>
      <UploadForm />
      {isPending ? (
        <p role="status">Loading meetings…</p>
      ) : isError ? (
        <div role="alert" className="space-y-2">
          <p>Could not load your meetings.</p>
          <Button variant="outline" onClick={() => void refetch()}>
            Try again
          </Button>
        </div>
      ) : data.items.length === 0 ? (
        <EmptyState title="No meetings yet">Upload a recording to get started.</EmptyState>
      ) : (
        <ul className="divide-y rounded-lg border">
          {data.items.map((meeting) => (
            <li key={meeting.id} className="flex justify-between gap-4 px-4 py-3">
              <Link href={`/meetings/${meeting.id}`} className="underline-offset-4 hover:underline">
                {meeting.title}
              </Link>
              <span className="text-sm text-muted-foreground">
                {meeting.durationMs !== null && `${clock(meeting.durationMs)} · `}
                {meeting.status}
                {meeting.transcriptionProvider &&
                  ` · transcription: ${meeting.transcriptionProvider}`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
