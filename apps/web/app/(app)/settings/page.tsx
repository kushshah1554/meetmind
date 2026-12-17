import { EmptyState } from '@/components/empty-state';

export default function SettingsPage() {
  return (
    <>
      <h1 className="mb-4 text-2xl font-semibold">Settings</h1>
      <EmptyState title="No settings yet">
        Workspace and account settings will appear here.
      </EmptyState>
    </>
  );
}
