'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { authClient } from './auth-client';

export function AuthForm({ mode }: { mode: 'login' | 'signup' }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const signup = mode === 'signup';

  async function run(request: () => Promise<{ error: { message?: string } | null }>, to?: string) {
    setError('');
    setBusy(true);
    const result = await request().catch(() => ({ error: { message: 'Cannot reach the server' } }));
    // A full load, so no page cached for the previous user survives.
    if (!result.error && to) return window.location.assign(to);
    if (result.error) setError(result.error.message ?? 'Something went wrong, try again');
    setBusy(false);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const email = String(form.get('email'));
    const password = String(form.get('password'));
    void run(
      () =>
        signup
          ? authClient.signUp.email({ email, password, name: String(form.get('name')) })
          : authClient.signIn.email({ email, password }),
      '/',
    );
  }

  return (
    <main>
      <h1>{signup ? 'Create your account' : 'Log in to MeetMind'}</h1>
      <form onSubmit={submit}>
        {signup && (
          <p>
            <label>
              Name <input name="name" autoComplete="name" required />
            </label>
          </p>
        )}
        <p>
          <label>
            Email <input name="email" type="email" autoComplete="email" required />
          </label>
        </p>
        <p>
          <label>
            Password{' '}
            <input
              name="password"
              type="password"
              autoComplete={signup ? 'new-password' : 'current-password'}
              minLength={signup ? 8 : undefined}
              required
            />
          </label>
        </p>
        <button disabled={busy}>{signup ? 'Sign up' : 'Log in'}</button>
      </form>
      <p>
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void run(() => authClient.signIn.social({ provider: 'github', callbackURL: '/' }))
          }
        >
          Continue with GitHub
        </button>
      </p>
      <p role="alert">{error}</p>
      <p>
        {signup ? (
          <Link href="/login">Already have an account? Log in</Link>
        ) : (
          <Link href="/signup">No account? Sign up</Link>
        )}
      </p>
    </main>
  );
}
