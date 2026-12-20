'use client';

import { WORKSPACE_COOKIE } from '@meetmind/shared';
import { useMutation } from '@tanstack/react-query';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { apiSend } from '@/lib/api';

export default function InvitePage() {
  // Joining takes a click, so that nothing that merely opens the link does it.
  const join = useMutation({
    mutationFn: async () => {
      const token = window.location.hash.slice(1);
      const response = await apiSend('POST', '/invites/accept', { token });
      const { workspaceId } = (await response.json()) as { workspaceId: string };
      document.cookie = `${WORKSPACE_COOKIE}=${workspaceId}; path=/; max-age=31536000; samesite=lax`;
      window.location.assign('/meetings');
    },
  });

  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center gap-4 p-6">
      <h1 className="text-2xl font-semibold">Join a workspace</h1>
      <p className="text-sm text-muted-foreground">
        You need an account first:{' '}
        <Link href="/login" className="underline">
          log in
        </Link>{' '}
        or{' '}
        <Link href="/signup" className="underline">
          sign up
        </Link>
        , then open this link again.
      </p>
      <Button type="button" disabled={join.isPending} onClick={() => join.mutate()}>
        Join
      </Button>
      {join.isError && <p role="alert">{join.error.message}</p>}
    </main>
  );
}
