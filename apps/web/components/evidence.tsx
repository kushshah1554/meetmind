// 3723000 -> "1:02:03"
export const clock = (ms: number) =>
  new Date(ms)
    .toISOString()
    .slice(11, 19)
    .replace(/^00:0?|^0/, '');

/** The quote an item came from, with its time as a link into the audio. */
export function Evidence({
  item,
  seek,
}: {
  item: { timeMs: number | null; quote: string | null };
  /** Absent where there is no audio to play. */
  seek?: (ms: number) => void;
}) {
  if (!item.quote) return null;
  return (
    <p className="text-muted-foreground">
      {item.timeMs !== null &&
        (seek ? (
          <button type="button" className="mr-2 hover:underline" onClick={() => seek(item.timeMs!)}>
            {clock(item.timeMs)}
          </button>
        ) : (
          <span className="mr-2">{clock(item.timeMs)}</span>
        ))}
      “{item.quote}”
    </p>
  );
}
