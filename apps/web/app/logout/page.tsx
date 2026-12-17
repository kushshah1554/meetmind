'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { authClient } from '../../components/auth-client';

// A button, not sign-out on page load: a link from another site must not log you out.
export default function LogoutPage() {
  const [error, setError] = useState('');

  async function logOut() {
    const result = await authClient.signOut().catch(() => ({ error: true }));
    if (result.error) return setError('Could not log out, try again');
    window.location.assign('/login');
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center gap-4 p-6">
      <h1 className="text-2xl font-semibold">Log out of MeetMind?</h1>
      <Button onClick={() => void logOut()}>Log out</Button>
      <p role="alert">{error}</p>
      <Link href="/" className="text-sm underline">
        Cancel
      </Link>
    </main>
  );
}
