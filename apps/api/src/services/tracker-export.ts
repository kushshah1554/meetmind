import type { TrackedItem } from '@meetmind/shared';

const cell = (value: string) => {
  // A spreadsheet runs a cell that starts like a formula; the quote mark keeps it as text.
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
};

export function toCsv(items: TrackedItem[]) {
  const rows = [
    ['Task', 'Owner', 'Due date', 'Status', 'Priority', 'Meeting'],
    ...items.map((i) => [
      i.task,
      i.owner ?? '',
      i.dueDate ?? '',
      i.status,
      i.priority ?? '',
      i.meetingTitle,
    ]),
  ];
  // The mark at the start makes Excel read it as UTF-8.
  return `\uFEFF${rows.map((row) => row.map(cell).join(',')).join('\r\n')}\r\n`;
}

const escape = (text: string) => text.replace(/[\\;,]/g, '\\$&').replace(/\r\n|\r|\n/g, '\\n');

/** Lines may be 75 bytes at most; the rest continues on the next, after a space. */
function fold(line: string) {
  let out = '';
  let bytes = 0;
  // By code point, so that no character is cut in half.
  for (const char of line) {
    const size = Buffer.byteLength(char);
    if (bytes + size > 75) {
      out += '\r\n ';
      bytes = 1;
    }
    out += char;
    bytes += size;
  }
  return out;
}

const day = (date: string) => date.replaceAll('-', '');

/** An all-day event for each item with a due date: calendar apps show these, not tasks. */
export function toIcs(items: TrackedItem[], now = new Date()) {
  const stamp = `${now.toISOString().slice(0, 19).replace(/[-:]/g, '')}Z`;
  const events = items.flatMap((i) =>
    i.dueDate
      ? [
          'BEGIN:VEVENT',
          // The same every time, so importing again updates instead of repeating.
          `UID:${i.id}@meetmind`,
          `DTSTAMP:${stamp}`,
          `DTSTART;VALUE=DATE:${day(i.dueDate)}`,
          `SUMMARY:${escape(`${i.status === 'done' ? '[done] ' : ''}${i.task}`)}`,
          `DESCRIPTION:${escape([i.owner && `Owner: ${i.owner}`, `Meeting: ${i.meetingTitle}`].filter(Boolean).join('\n'))}`,
          'END:VEVENT',
        ]
      : [],
  );
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//MeetMind//Action items//EN',
    ...events,
    'END:VCALENDAR',
  ];
  return `${lines.map(fold).join('\r\n')}\r\n`;
}
