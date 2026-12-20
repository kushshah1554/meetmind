'use client';

import { Button } from '@/components/ui/button';

/** Catches an error thrown while a page draws, so that the whole app does not go blank. */
export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center gap-4 p-6">
      <h1 className="text-2xl font-semibold">Something went wrong</h1>
      <p className="text-sm text-muted-foreground">
        This page could not be shown. Your meetings are safe.
      </p>
      <div className="flex gap-2">
        <Button type="button" onClick={reset}>
          Try again
        </Button>
        <Button type="button" variant="outline" onClick={() => window.location.assign('/')}>
          Go to meetings
        </Button>
      </div>
    </main>
  );
}
