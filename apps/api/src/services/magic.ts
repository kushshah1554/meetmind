const ascii = (head: Uint8Array, from: number, text: string) =>
  [...text].every((c, i) => head[from + i] === c.charCodeAt(0));

/** What a file's first bytes must look like for each type we accept (see UPLOAD_TYPES). */
const SIGNATURES: Record<string, (head: Uint8Array) => boolean> = {
  // An ID3 tag, or an MPEG frame header (eleven set bits).
  'audio/mpeg': (h) => ascii(h, 0, 'ID3') || (h[0] === 0xff && ((h[1] ?? 0) & 0xe0) === 0xe0),
  'audio/wav': (h) => ascii(h, 0, 'RIFF') && ascii(h, 8, 'WAVE'),
  'audio/ogg': (h) => ascii(h, 0, 'OggS'),
  // EBML header, shared by WebM and Matroska.
  'video/webm': (h) => h[0] === 0x1a && h[1] === 0x45 && h[2] === 0xdf && h[3] === 0xa3,
  'audio/mp4': (h) => ascii(h, 4, 'ftyp'),
  'video/mp4': (h) => ascii(h, 4, 'ftyp'),
};

/** Whether the first bytes of a file fit the type it was announced as. */
export const looksLike = (mime: string, head: Uint8Array) => SIGNATURES[mime]?.(head) ?? false;
