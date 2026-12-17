import { EmptyState } from '@/components/empty-state';

export default function ActionItemsPage() {
  return (
    <>
      <h1 className="mb-4 text-2xl font-semibold">Action items</h1>
      <EmptyState title="No action items yet">
        Tasks found in your meetings will be listed here.
      </EmptyState>
    </>
  );
}
