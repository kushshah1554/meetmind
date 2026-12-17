'use client';

import Link from 'next/link';
import { useState } from 'react';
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
    <main>
      <h1>Log out of MeetMind?</h1>
      <button type="button" onClick={() => void logOut()}>
        Log out
      </button>
      <p role="alert">{error}</p>
      <Link href="/">Cancel</Link>
    </main>
  );
}
