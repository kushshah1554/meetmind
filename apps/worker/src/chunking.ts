import { estimateTokens } from './llm.js';

export type Spoken = { startMs: number; endMs: number; text: string; speaker: string | null };
export type Chunk = {
  lines: Spoken[];
  /** What the model reads: one `[00:12:31] Priya: …` per line. */
  text: string;
};

const MIN_TOKENS = 1500;
const MAX_TOKENS = 2500;
const OVERLAP_TOKENS = 150;
// A line is cut here even mid-sentence, for speech that was written without punctuation.
const MAX_LINE_TOKENS = 400;
const SENTENCE_END = /[.?!…।。？！]["'”’)\]]*$/;

// Also keeps a line break in a speaker's name from faking a line of its own.
const flat = (text: string) => text.replace(/\s+/g, ' ').trim();

export function renderLine({ startMs, speaker, text }: Spoken) {
  const time = new Date(startMs).toISOString().slice(11, 19);
  return `[${time}] ${speaker === null ? '' : `${flat(speaker)}: `}${text}`;
}

/** Joins segments that stop mid-sentence, so that no line, and so no chunk, ends there. */
export function toLines(segments: Spoken[]) {
  const lines: Spoken[] = [];
  for (const segment of segments) {
    const text = flat(segment.text);
    if (!text) continue;
    const last = lines.at(-1);
    if (
      last &&
      last.speaker === segment.speaker &&
      !SENTENCE_END.test(last.text) &&
      estimateTokens(`${last.text} ${text}`) <= MAX_LINE_TOKENS
    ) {
      last.text += ` ${text}`;
      last.endMs = segment.endMs;
    } else {
      lines.push({ ...segment, text });
    }
  }
  return lines;
}

/**
 * Chunks of 1,500 to 2,500 tokens (the last may be shorter), ending where the speaker
 * changes if possible. Each repeats the last few lines of the one before, for context.
 */
export function chunkTranscript(segments: Spoken[]): Chunk[] {
  const lines = toLines(segments);
  const costs = lines.map((line) => estimateTokens(`${renderLine(line)}\n`));
  const size = (from: number, to: number) => costs.slice(from, to).reduce((a, b) => a + b, 0);
  const chunks: Chunk[] = [];
  let start = 0;
  let fresh = 0; // the first line no chunk has had yet
  while (fresh < lines.length) {
    let end = fresh + 1;
    while (end < lines.length && size(start, end + 1) <= MAX_TOKENS) end++;
    if (end < lines.length) {
      // Back up to a change of speaker, unless that leaves too little.
      for (let cut = end; cut > fresh && size(start, cut) >= MIN_TOKENS; cut--) {
        if (lines[cut]!.speaker !== lines[cut - 1]!.speaker) {
          end = cut;
          break;
        }
      }
    }
    const taken = lines.slice(start, end);
    chunks.push({ lines: taken, text: taken.map(renderLine).join('\n') });
    fresh = end;
    // At least one line is repeated, even a long one.
    start = end - 1;
    while (size(start - 1, end) <= OVERLAP_TOKENS) start--;
  }
  return chunks;
}
