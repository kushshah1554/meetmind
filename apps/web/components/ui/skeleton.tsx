import { cn } from '@/lib/utils';

/** A grey block where content will be. The text is for screen readers. */
export function Skeleton({
  className,
  label = 'Loading…',
}: {
  className?: string;
  label?: string;
}) {
  return (
    <div role="status" className={cn('animate-pulse rounded-md bg-muted', className)}>
      <span className="sr-only">{label}</span>
    </div>
  );
}

export const SkeletonList = ({ rows = 4 }: { rows?: number }) => (
  <div className="space-y-2" aria-busy>
    {Array.from({ length: rows }, (_, i) => (
      <Skeleton key={i} className="h-12 w-full" label={i ? '' : 'Loading…'} />
    ))}
  </div>
);
