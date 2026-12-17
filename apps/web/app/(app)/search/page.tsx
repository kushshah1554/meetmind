import { EmptyState } from '@/components/empty-state';

export default function SearchPage() {
  return (
    <>
      <h1 className="mb-4 text-2xl font-semibold">Search</h1>
      <EmptyState title="Nothing to search yet">
        Search across every meeting will appear here.
      </EmptyState>
    </>
  );
}
