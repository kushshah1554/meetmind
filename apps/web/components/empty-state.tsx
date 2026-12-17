import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

export function EmptyState({ title, children }: { title: string; children: string }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{children}</CardDescription>
      </CardHeader>
    </Card>
  );
}
