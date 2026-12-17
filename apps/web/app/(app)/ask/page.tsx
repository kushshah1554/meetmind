import { EmptyState } from '@/components/empty-state';

export default function AskPage() {
  return (
    <>
      <h1 className="mb-4 text-2xl font-semibold">Ask</h1>
      <EmptyState title="Nothing to ask about yet">
        Ask questions and get answers that cite the moment in a meeting.
      </EmptyState>
    </>
  );
}
