'use client';

import { meetingListSchema } from '@meetmind/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { EmptyState } from '@/components/empty-state';
import { SampleMeeting } from '@/components/sample-meeting';
import { Button } from '@/components/ui/button';
import { SkeletonList } from '@/components/ui/skeleton';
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
        <SkeletonList />
      ) : isError ? (
        <div role="alert" className="space-y-2">
          <p>Could not load your meetings.</p>
          <Button variant="outline" onClick={() => void refetch()}>
            Try again
          </Button>
        </div>
      ) : data.items.length === 0 ? (
        <EmptyState title="No meetings yet" action={<SampleMeeting />}>
          Upload a recording above, or look around with a short sample meeting first.
        </EmptyState>
      ) : (
        <ul className="divide-y rounded-lg border">
          {data.items.map((meeting) => (
            <li
              key={meeting.id}
              className="flex flex-wrap justify-between gap-x-4 gap-y-1 px-4 py-3"
            >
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
