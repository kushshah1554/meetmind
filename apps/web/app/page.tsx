import { cookies } from 'next/headers';
import Link from 'next/link';
import { redirect } from 'next/navigation';

export default async function HomePage() {
  const response = await fetch(`${process.env.API_URL}/me`, {
    headers: { cookie: (await cookies()).toString() },
    cache: 'no-store',
  });
  if (response.status === 401) redirect('/login');
  if (!response.ok) throw new Error(`GET /me failed with ${response.status}`);
  const { user, workspace } = (await response.json()) as {
    user: { name: string };
    workspace: { name: string };
  };

  return (
    <main>
      <h1>MeetMind</h1>
      <p>
        Signed in as {user.name}, in {workspace.name}.
      </p>
      <p>Upload a meeting, get a searchable transcript, summary and action items.</p>
      <Link href="/logout">Log out</Link>
    </main>
  );
}
