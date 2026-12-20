/** A short invented meeting, so a new account has something to look at. */
const SEGMENTS: [speaker: 0 | 1, startMs: number, endMs: number, text: string][] = [
  [
    0,
    0,
    6000,
    'Thanks for joining. Today we need to settle the launch date for the new dashboard.',
  ],
  [
    1,
    6000,
    13000,
    'Engineering is ready by the end of the month, but the onboarding emails still need writing.',
  ],
  [
    0,
    13000,
    22000,
    "Let's launch on the fifteenth of next month, then. Sam, can you finish the onboarding emails by Friday?",
  ],
  [1, 22000, 28000, "Yes, I'll send the draft emails to the team by Friday."],
  [
    0,
    28000,
    37000,
    'Good. We also need pricing. Last time we worried about overspending on the free tier.',
  ],
  [
    1,
    37000,
    46000,
    'I suggest we cap the free tier at three users, and review the numbers after the first month.',
  ],
  [
    0,
    46000,
    55000,
    "Agreed, we go with three users on the free tier. I'll update the pricing page by Wednesday.",
  ],
  [
    1,
    55000,
    63000,
    'One open question: do we announce on social media before or after the launch?',
  ],
  [0, 63000, 70000, "Let's decide that next week. Thanks everyone."],
];

export const SAMPLE = {
  title: 'Sample: launch planning',
  durationMs: 70_000,
  speakers: ['Priya', 'Sam'],
  segments: SEGMENTS,
  summary: {
    tldr: 'The team set the launch for the fifteenth of next month and capped the free tier at three users.',
    topics: [
      { title: 'Launch date', timeMs: 0 },
      { title: 'Free tier pricing', timeMs: 28_000 },
      { title: 'Announcement plan', timeMs: 55_000 },
    ],
    overview:
      'Engineering is ready, but the onboarding emails still need writing. Pricing worries centred on the free tier, which will be capped.\nWhether to announce on social media before or after the launch was left for next week.',
  },
  // Quotes are exact words from the transcript, as the real checks require.
  actions: [
    {
      task: 'Send the draft onboarding emails to the team',
      speaker: 1,
      days: 3,
      ms: 22_000,
      quote: "I'll send the draft emails to the team by Friday",
    },
    {
      task: 'Update the pricing page',
      speaker: 0,
      days: 5,
      ms: 46_000,
      quote: "I'll update the pricing page by Wednesday",
    },
  ],
  decisions: [
    {
      kind: 'decision' as const,
      text: 'Launch on the fifteenth of next month',
      by: 'Priya',
      ms: 13_000,
      quote: "Let's launch on the fifteenth of next month",
    },
    {
      kind: 'decision' as const,
      text: 'Cap the free tier at three users',
      by: 'Priya, Sam',
      ms: 46_000,
      quote: 'we go with three users on the free tier',
    },
    {
      kind: 'open_question' as const,
      text: 'Announce on social media before or after the launch?',
      by: null,
      ms: 55_000,
      quote: 'do we announce on social media before or after the launch',
    },
  ],
};
