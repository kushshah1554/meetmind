import type { MeetingProgress } from '@meetmind/shared';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';

const STEPS = ['Uploaded', 'Processing audio', 'Transcribing', 'Analyzing', 'Ready'];

export function StageStepper({
  status,
  stages,
  onRetry,
  retrying,
  retryError,
}: MeetingProgress & { onRetry?: () => void; retrying?: boolean; retryError?: string }) {
  const stage = (name: string) => stages.find((s) => s.stage === name);
  const done = (name: string) => stage(name)?.status === 'completed';
  // Analyzing covers every stage after the transcript.
  const current =
    status === 'ready'
      ? STEPS.length
      : status === 'uploading'
        ? 0
        : !done('media')
          ? 1
          : !done('transcribe')
            ? 2
            : 3;
  const analyzing =
    stage('analyze')?.progress != null ? `Analyzing ${stage('analyze')!.progress}%` : 'Analyzing';
  const transcribing =
    stage('diarize')?.status === 'active'
      ? 'Identifying speakers'
      : stage('transcribe')?.progress != null
        ? `Transcribing ${stage('transcribe')!.progress}%`
        : 'Transcribing';

  return (
    <div className="mb-6 text-sm">
      <ol aria-label="Progress" className="flex flex-wrap gap-x-2 gap-y-1">
        {STEPS.map((label, i) => (
          <li
            key={label}
            aria-current={i === current ? 'step' : undefined}
            className={cn(
              'after:ml-2 after:text-muted-foreground after:content-["→"] last:after:content-none',
              i > current && 'text-muted-foreground',
              i === current && 'font-semibold',
              i === current && status === 'failed' && 'text-destructive',
            )}
          >
            {i < current && '✓ '}
            {i === 2 && current === 2 ? transcribing : i === 3 && current === 3 ? analyzing : label}
          </li>
        ))}
      </ol>
      <p role="status" className="mt-1 text-muted-foreground">
        {status === 'failed' &&
          `Processing failed while: ${STEPS[current]?.toLowerCase()}. ${stages.find((s) => s.error)?.error ?? ''}`}
        {status === 'queued' && 'Waiting in the queue…'}
        {status === 'uploading' && 'The upload has not finished.'}
      </p>
      {status === 'failed' && onRetry && (
        <div className="mt-2 flex items-center gap-3">
          <Button type="button" size="sm" disabled={retrying} onClick={onRetry}>
            Retry
          </Button>
          {retryError && (
            <span role="alert" className="text-destructive">
              {retryError}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
