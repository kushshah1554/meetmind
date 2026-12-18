import type { z } from 'zod';
import type { transcriptViewSchema } from '@meetmind/shared';

type View = z.infer<typeof transcriptViewSchema>;

// 3723000 -> "1:02:03"
const clock = (ms: number) =>
  new Date(ms)
    .toISOString()
    .slice(11, 19)
    .replace(/^00:0?|^0/, '');

/** The meeting as Markdown: what a reader needs without opening the app. */
export function meetingMarkdown(view: View) {
  const names = new Map(view.speakers.map((s) => [s.id, s.name ?? s.label]));
  const at = (ms: number | null) => (ms === null ? '' : ` [${clock(ms)}]`);
  const out = [
    `# ${view.title}`,
    '',
    '> AI-generated, may contain errors. Check against the recording.',
  ];
  if (view.summary) {
    out.push('', '## Summary', '', view.summary.tldr);
    if (view.summary.topics.length)
      out.push('', ...view.summary.topics.map((t) => `- [${clock(t.timeMs)}] ${t.title}`));
    if (view.summary.overview) out.push('', view.summary.overview);
  }
  if (view.actionItems.length) {
    out.push('', '## Action items', '');
    for (const i of view.actionItems) {
      const owner = i.ownerSpeakerId ? names.get(i.ownerSpeakerId) : i.ownerName;
      const details = [owner, i.dueDate && `due ${i.dueDate}`].filter(Boolean).join(', ');
      out.push(
        `- [${i.status === 'done' ? 'x' : ' '}] ${i.task}${details && ` (${details})`}${at(i.timeMs)}`,
      );
    }
  }
  for (const [kind, title] of [
    ['decision', 'Decisions'],
    ['open_question', 'Open questions'],
  ] as const) {
    const rows = view.decisions.filter((d) => d.kind === kind);
    if (!rows.length) continue;
    out.push('', `## ${title}`, '');
    for (const d of rows)
      out.push(`- ${d.text}${d.decidedBy ? ` (${d.decidedBy})` : ''}${at(d.timeMs)}`);
  }
  if (view.segments.length) {
    out.push('', '## Transcript', '');
    for (const s of view.segments) {
      const who = s.speakerId ? `**${names.get(s.speakerId)}:** ` : '';
      out.push(`[${clock(s.startMs)}] ${who}${s.text}`, '');
    }
  }
  return `${out.join('\n').trimEnd()}\n`;
}
