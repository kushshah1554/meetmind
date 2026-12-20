import type { AskEvent } from '@meetmind/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { OutgoingHttpHeaders } from 'node:http';

// Keeps proxies from closing a quiet stream; a local model can think for minutes.
const PING_MS = 15_000;

/** Sends an answer as Server-Sent Events. A reader who leaves stops the model. */
export async function streamAnswer(
  request: FastifyRequest,
  reply: FastifyReply,
  events: (signal: AbortSignal) => AsyncIterable<AskEvent>,
) {
  reply.hijack();
  const stream = reply.raw;
  if (stream.destroyed) return;
  stream.writeHead(200, {
    ...(reply.getHeaders() as OutgoingHttpHeaders),
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache, no-transform',
  });
  const gone = new AbortController();
  stream.on('close', () => gone.abort());
  const send = (event: AskEvent) => void stream.write(`data: ${JSON.stringify(event)}\n\n`);
  const ping = setInterval(() => stream.write(': ping\n\n'), PING_MS);
  try {
    for await (const event of events(gone.signal)) send(event);
  } catch (err) {
    if (!gone.signal.aborted) {
      request.log.warn({ err }, 'could not answer');
      // Not the error itself: it can name hosts.
      send({ type: 'error', message: 'The model could not answer. Try again.' });
    }
  } finally {
    clearInterval(ping);
    stream.end();
  }
}
