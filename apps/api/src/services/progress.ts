import { PROGRESS_CHANNEL } from '@meetmind/shared/queue';
import type { Redis } from 'ioredis';

type Watcher = { changed: () => void; end: () => void };

/** One Redis subscription, shared by every open event stream. */
export function progressFeed(redis: Redis, onError: (err: unknown) => void) {
  const subscriber = redis.duplicate({ maxRetriesPerRequest: null });
  const watchers = new Map<string, Set<Watcher>>();
  subscriber.on('error', onError);
  subscriber.on('message', (_, meetingId) => watchers.get(meetingId)?.forEach((w) => w.changed()));
  // Messages sent while disconnected are lost, so everyone reads again.
  subscriber.on('ready', () => watchers.forEach((set) => set.forEach((w) => w.changed())));
  subscriber.subscribe(PROGRESS_CHANNEL).catch(onError);

  return {
    watch(meetingId: string, watcher: Watcher) {
      const set = watchers.get(meetingId) ?? new Set<Watcher>();
      watchers.set(meetingId, set.add(watcher));
      return () => {
        set.delete(watcher);
        if (!set.size) watchers.delete(meetingId);
      };
    },
    close() {
      watchers.forEach((set) => set.forEach((w) => w.end()));
      subscriber.disconnect();
    },
  };
}

export type ProgressFeed = ReturnType<typeof progressFeed>;
