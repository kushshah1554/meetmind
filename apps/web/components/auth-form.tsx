'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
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
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center gap-4 p-6">
      <h1 className="text-2xl font-semibold">
        {signup ? 'Create your account' : 'Log in to MeetMind'}
      </h1>
      <form onSubmit={submit} className="space-y-3">
        {signup && (
          <div className="space-y-1">
            <Label htmlFor="name">Name</Label>
            <Input id="name" name="name" autoComplete="name" required />
          </div>
        )}
        <div className="space-y-1">
          <Label htmlFor="email">Email</Label>
          <Input id="email" name="email" type="email" autoComplete="email" required />
        </div>
        <div className="space-y-1">
          <Label htmlFor="password">Password</Label>
          <Input
            id="password"
            name="password"
            type="password"
            autoComplete={signup ? 'new-password' : 'current-password'}
            minLength={signup ? 8 : undefined}
            required
          />
        </div>
        <Button type="submit" className="w-full" disabled={busy}>
          {signup ? 'Sign up' : 'Log in'}
        </Button>
      </form>
      <Button
        variant="outline"
        disabled={busy}
        onClick={() =>
          void run(() => authClient.signIn.social({ provider: 'github', callbackURL: '/' }))
        }
      >
        Continue with GitHub
      </Button>
      <p role="alert" className="text-sm text-destructive">
        {error}
      </p>
      <Link href={signup ? '/login' : '/signup'} className="text-sm underline">
        {signup ? 'Already have an account? Log in' : 'No account? Sign up'}
      </Link>
    </main>
  );
}
