'use client';

import { MAX_UPLOAD_BYTES, UPLOAD_TYPES, uploadTypeFor } from '@meetmind/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useState, type ChangeEvent } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { uploadRecording } from '@/lib/upload';

const ACCEPT = Object.keys(UPLOAD_TYPES)
  .map((extension) => `.${extension}`)
  .join(',');

export function UploadForm() {
  const queryClient = useQueryClient();
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState('');

  async function choose(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    input.value = ''; // so picking the same file again (to resume) fires a change
    setError('');
    if (!uploadTypeFor(file.name)) return setError(`Choose one of: ${ACCEPT}`);
    if (!file.size || file.size > MAX_UPLOAD_BYTES) {
      return setError(`The file must be under ${MAX_UPLOAD_BYTES / 1024 / 1024} MB and not empty`);
    }

    setProgress(0);
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    try {
      await uploadRecording(file, setProgress);
    } catch (e) {
      setError(`${e instanceof Error ? e.message : 'Upload failed'}. Choose the file to resume.`);
    } finally {
      window.removeEventListener('beforeunload', warn);
      setProgress(null);
      void queryClient.invalidateQueries({ queryKey: ['meetings'] });
    }
  }

  return (
    <div className="mb-4 space-y-2">
      <Label htmlFor="recording">Upload a recording (audio or video, up to 500 MB)</Label>
      <Input
        id="recording"
        type="file"
        accept={ACCEPT}
        disabled={progress !== null}
        onChange={(event) => void choose(event)}
      />
      {progress !== null && (
        <p className="flex items-center gap-2 text-sm">
          <progress className="w-full" value={progress} max={1} aria-label="Upload progress" />
          <span>{Math.floor(progress * 100)}%</span>
        </p>
      )}
      <p role="alert" className="text-sm text-destructive">
        {error}
      </p>
    </div>
  );
}
