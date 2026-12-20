'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { apiSend, useMe } from '@/lib/api';

/** Adds the sample meeting and opens it. Not shown to viewers, who cannot add meetings. */
export function SampleMeeting() {
  const client = useQueryClient();
  const router = useRouter();
  const viewer = useMe().data?.workspace.role === 'viewer';
  const add = useMutation({
    mutationFn: async () => {
      const response = await apiSend('POST', '/meetings/sample');
      return ((await response.json()) as { meetingId: string }).meetingId;
    },
    onSuccess: async (meetingId) => {
      await client.invalidateQueries({ queryKey: ['meetings'] });
      router.push(`/meetings/${meetingId}`);
    },
  });
  if (viewer) return null;
  return (
    <div className="space-y-2">
      <Button type="button" disabled={add.isPending} onClick={() => add.mutate()}>
        Try a sample meeting
      </Button>
      {add.isError && <p role="alert">{add.error.message}</p>}
    </div>
  );
}
