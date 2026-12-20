'use client';

import { WORKSPACE_COOKIE } from '@meetmind/shared';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { ThemeToggle } from '@/components/theme-toggle';
import { useMe } from '@/lib/api';
import { cn } from '@/lib/utils';

const NAV = [
  { href: '/meetings', label: 'Meetings' },
  { href: '/search', label: 'Search (/)' },
  { href: '/ask', label: 'Ask' },
  { href: '/action-items', label: 'Action items' },
  { href: '/settings', label: 'Settings' },
];

// A full reload drops every cached query from the previous workspace.
function switchWorkspace(id: string) {
  document.cookie = `${WORKSPACE_COOKIE}=${id}; path=/; max-age=31536000; samesite=lax`;
  window.location.reload();
}

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { data: me } = useMe();
  const router = useRouter();
  // "/" goes to the search box, unless a box is where the person is typing already.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement;
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
      if (target.closest('input, textarea, select, [contenteditable]')) return;
      event.preventDefault();
      const box = document.getElementById('search-q');
      if (box) box.focus();
      else router.push('/search');
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [router]);

  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:m-2 focus:rounded-md focus:bg-background focus:px-3 focus:py-2"
      >
        Skip to content
      </a>
      <aside className="border-b bg-sidebar p-4 md:w-56 md:border-r md:border-b-0">
        <p className="mb-4 font-semibold">MeetMind</p>
        <nav aria-label="Main" className="flex flex-wrap gap-1 md:flex-col">
          {NAV.map(({ href, label }) => (
            <Link
              key={href}
              href={href}
              aria-current={pathname === href ? 'page' : undefined}
              className={cn(
                'rounded-md px-3 py-1.5 text-sm hover:bg-sidebar-accent',
                pathname === href && 'bg-sidebar-accent font-medium',
              )}
            >
              {label}
            </Link>
          ))}
        </nav>
      </aside>
      <div className="min-w-0 flex-1">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b px-6 py-3">
          <label className="text-sm">
            <span className="sr-only">Workspace</span>
            <select
              className="rounded-md border bg-background px-2 py-1"
              value={me?.workspace.id ?? ''}
              disabled={!me}
              onChange={(event) => switchWorkspace(event.target.value)}
            >
              {me?.workspaces.map((workspace) => (
                <option key={workspace.id} value={workspace.id}>
                  {workspace.name}
                </option>
              ))}
            </select>
          </label>
          <div className="flex items-center gap-4 text-sm">
            <ThemeToggle />
            <span className="text-muted-foreground">{me?.user.name}</span>
            <Link href="/logout" className="underline">
              Log out
            </Link>
          </div>
        </header>
        <main id="main" className="p-6">
          {children}
        </main>
      </div>
    </div>
  );
}
