'use client';

import { useState, type MouseEvent, type RefObject } from 'react';

const BARS = 200;

export function AudioPlayer({
  url,
  peaks,
  audioRef,
  onTime,
}: {
  url: string;
  peaks: number[];
  audioRef: RefObject<HTMLAudioElement | null>;
  onTime: (ms: number) => void;
}) {
  const [played, setPlayed] = useState(0); // 0 to 1
  // The loudest peak in each bar's share of the recording.
  const size = Math.max(1, Math.ceil(peaks.length / BARS));
  const bars = Array.from({ length: Math.ceil(peaks.length / size) }, (_, i) =>
    Math.max(...peaks.slice(i * size, (i + 1) * size)),
  );

  // For the mouse only: the audio controls below do the same from the keyboard.
  function seek(event: MouseEvent<SVGSVGElement>) {
    const audio = audioRef.current;
    if (!audio?.duration) return;
    const box = event.currentTarget.getBoundingClientRect();
    audio.currentTime = ((event.clientX - box.left) / box.width) * audio.duration;
  }

  return (
    <div className="space-y-2">
      {bars.length > 0 && (
        <svg
          viewBox={`0 0 ${bars.length} 100`}
          preserveAspectRatio="none"
          className="h-16 w-full cursor-pointer"
          onClick={seek}
          aria-hidden
        >
          {bars.map((peak, i) => (
            <rect
              key={i}
              x={i + 0.15}
              width={0.7}
              y={50 - Math.max(peak * 50, 1)}
              height={Math.max(peak * 100, 2)}
              className={i / bars.length < played ? 'fill-primary' : 'fill-muted-foreground/40'}
            />
          ))}
        </svg>
      )}
      <audio
        ref={audioRef}
        src={url}
        controls
        preload="metadata"
        className="w-full"
        onTimeUpdate={(event) => {
          const { currentTime, duration } = event.currentTarget;
          setPlayed(currentTime / duration || 0);
          onTime(currentTime * 1000);
        }}
      />
    </div>
  );
}
