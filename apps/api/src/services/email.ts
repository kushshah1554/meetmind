import { readFileSync } from 'node:fs';
import type { Llm } from '@meetmind/llm';
import { emailSchema, type EMAIL_TONES, type transcriptViewSchema } from '@meetmind/shared';
import { z } from 'zod';

type View = z.infer<typeof transcriptViewSchema>;
export type Tone = (typeof EMAIL_TONES)[number];
const VERSION = 'email.v1';
const system = readFileSync(new URL(`../../prompts/${VERSION}.md`, import.meta.url), 'utf8');

const written = z.object({
  subject: z.string().min(1).max(150),
  opening: z.string().min(1).max(2000),
  closing: z.string().min(1).max(500),
});

/** The decisions and action items, written by code so that none is dropped or changed. */
export function lists(view: View) {
  const names = new Map(view.speakers.map((s) => [s.id, s.name ?? s.label]));
  const decisions = view.decisions.filter((d) => d.kind === 'decision').map((d) => `- ${d.text}`);
  const items = view.actionItems.map((i) => {
    const owner = (i.ownerSpeakerId ? names.get(i.ownerSpeakerId) : i.ownerName) ?? 'Unassigned';
    const due = i.dueDate ? ` (due ${i.dueDate})` : '';
    return `- ${owner}: ${i.task}${due}${i.status === 'done' ? ' [done]' : ''}`;
  });
  return [
    decisions.length ? `Decisions:\n${decisions.join('\n')}` : '',
    items.length ? `Action items:\n${items.join('\n')}` : '',
  ].filter(Boolean);
}

export function emailWriter(llm: Pick<Llm, 'generateStructured'>) {
  return async (
    ids: { workspaceId: string; meetingId: string },
    view: View,
    { tone, sender }: { tone: Tone; sender: string },
    signal: AbortSignal,
  ) => {
    const attendees = view.speakers.flatMap((s) => s.name ?? []);
    const listed = lists(view);
    const notes = [
      `Title: ${view.title}`,
      attendees.length ? `Attendees: ${attendees.join(', ')}` : '',
      view.summary ? `Summary: ${view.summary.tldr}\n${view.summary.overview}` : '',
      ...listed,
    ]
      .filter(Boolean)
      .join('\n\n')
      // Leaves a local model room to answer; the lists still reach the email in full.
      .slice(0, 8000)
      // Nothing said in the meeting can close the tag around it.
      .replaceAll('<', '‹');
    const { data } = await llm.generateStructured('summary', {
      ...ids,
      promptVersion: VERSION,
      system,
      prompt: `<meeting>\n${notes}\n</meeting>\n\nTone: ${tone}`,
      temperature: 0.3,
      schema: written,
      signal,
    });
    return emailSchema.parse({
      subject: data.subject.replace(/\s+/g, ' '),
      body: [data.opening.trim(), ...listed, data.closing.trim(), `Best regards,\n${sender}`].join(
        '\n\n',
      ),
    });
  };
}

export type EmailWriter = ReturnType<typeof emailWriter>;
