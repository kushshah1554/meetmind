import { createdMeetingSchema, uploadPlanSchema } from '@meetmind/shared';
import type { z } from 'zod';

const MAX_FAILURES = 5;

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function post(path: string, body: unknown = {}) {
  const response = await fetch(`/api${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (response.status === 401) window.location.assign('/login');
  if (!response.ok) {
    const problem = (await response.json().catch(() => null)) as { detail?: string } | null;
    throw new HttpError(response.status, problem?.detail ?? `Request failed (${response.status})`);
  }
  return response.status === 204 ? null : ((await response.json()) as unknown);
}

// XMLHttpRequest, because fetch cannot report upload progress.
function put(url: string, body: Blob, contentType: string | null, onSent: (bytes: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    if (contentType) xhr.setRequestHeader('content-type', contentType);
    xhr.upload.onprogress = (event) => onSent(event.loaded);
    xhr.onload = () =>
      xhr.status < 300 ? resolve() : reject(new Error(`Storage answered ${xhr.status}`));
    xhr.onerror = () => reject(new Error('Connection lost'));
    xhr.send(body);
  });
}

async function send(
  file: File,
  plan: z.infer<typeof uploadPlanSchema>,
  onSent: (bytes: number) => void,
  onStored: () => void,
) {
  if (plan.type === 'single') {
    // Not file.type: the URL is signed for the type the API chose.
    await put(plan.url, file.slice(0, file.size, ''), plan.contentType, onSent);
    return;
  }
  const slice = (n: number) => file.slice((n - 1) * plan.partSize, n * plan.partSize, '');
  let done = plan.uploaded.reduce((sum, n) => sum + slice(n).size, 0);
  onSent(done);
  // shortcut: one part at a time; send a few in parallel if fast links feel slow.
  for (const { number, url } of plan.parts) {
    const part = slice(number);
    await put(url, part, null, (bytes) => onSent(done + bytes));
    done += part.size;
    onStored();
  }
}

const backOnline = () =>
  navigator.onLine
    ? Promise.resolve()
    : new Promise((resolve) => window.addEventListener('online', resolve, { once: true }));

/** Uploads a recording straight to storage. Choosing the same file again resumes it. */
export async function uploadRecording(file: File, onProgress: (fraction: number) => void) {
  const key = `upload:${file.name}:${file.size}:${file.lastModified}`;
  let meetingId = localStorage.getItem(key);
  let plan: z.infer<typeof uploadPlanSchema> | undefined;

  if (meetingId) {
    try {
      plan = uploadPlanSchema.parse(await post(`/meetings/${meetingId}/upload-url`));
    } catch (error) {
      // finished, deleted or someone else's: start over
      if (!(error instanceof HttpError && [404, 409].includes(error.status))) throw error;
    }
  }
  if (!plan) {
    const created = createdMeetingSchema.parse(
      await post('/meetings', { filename: file.name, size: file.size }),
    );
    meetingId = created.meetingId;
    plan = created.upload;
    localStorage.setItem(key, meetingId);
  }

  for (let failures = 0; ;) {
    try {
      await send(
        file,
        plan,
        (bytes) => onProgress(bytes / file.size),
        () => (failures = 0),
      );
      break;
    } catch (error) {
      if (++failures >= MAX_FAILURES) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** failures));
      await backOnline();
      // fresh URLs (they expire), listing only what storage does not have yet
      plan = uploadPlanSchema.parse(await post(`/meetings/${meetingId}/upload-url`));
    }
  }

  await post(`/meetings/${meetingId}/upload-complete`);
  localStorage.removeItem(key);
}
