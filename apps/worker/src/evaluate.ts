// Scores the analysis on AMI meetings: the real analyze stage runs on the human transcripts, and
// its action items and summaries are compared with what the AMI annotators wrote.
// pnpm --filter @meetmind/worker eval -- --out result.json [--only ES2004a,IS1009a] [--fresh]
import {
  actionItems,
  createDb,
  desc,
  eq,
  meetings,
  processingJobs,
  speakers,
  sql,
  summaries,
  transcriptSegments,
  workspaces,
} from '@meetmind/db';
import { createLlm, groqAdapter, llmFromEnv, ollamaEmbedder } from '@meetmind/llm';
import { loadEnv } from '@meetmind/shared/env';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { PARTS, type Part } from '@meetmind/shared/queue';
import { analyzeStage } from './analyze.js';

const EVALS = new URL('../../../evals/', import.meta.url);
// A different model family from the one judged, or a model grades its own kind too kindly: the
// default system is local Qwen, so the judge is not.
const JUDGE_MODEL = process.env.EVAL_JUDGE_MODEL ?? 'openai/gpt-oss-120b';
const { values: args } = parseArgs({
  args: process.argv.slice(2).filter((a) => a !== '--'),
  options: {
    out: { type: 'string' },
    only: { type: 'string' },
    fresh: { type: 'boolean', default: false },
    // Saves judge calls (a day's worth is limited) when only the summaries changed.
    'summary-only': { type: 'boolean', default: false },
  },
});
if (!args.out) throw new Error('Say where to write the result: --out result.json');

const env = loadEnv();
if (!env.GROQ_API_KEY) throw new Error('The judge runs on Groq: set GROQ_API_KEY');
const judged = [env.LLM.extract.model, env.LLM.summary.model];
if (judged.includes(JUDGE_MODEL))
  console.warn(`warning: the judge ${JUDGE_MODEL} also wrote what it judges`);
const manifest = JSON.parse(readFileSync(new URL('ami.json', EVALS), 'utf8')) as {
  meetings: { id: string; split: 'dev' | 'heldout' }[];
};
const only = args.only?.split(',');
const chosen = manifest.meetings.filter((m) => !only || only.includes(m.id));

// ---- what the system under test says about each meeting ----------------------------------

type Utterance = { startMs: number; endMs: number; speaker: string; text: string };
type Labels = { abstract: string[]; actions: string[]; decisions: string[] };
type Output = {
  actions: string[];
  /** The words each item was verified with, in the same order. */
  quotes?: string[];
  unverified: number;
  summary?: { tldr: string; topics: string[]; overview: string };
  seconds: number;
  /** Parts that failed on the first try (rate limits, bad JSON) and were run again. */
  retried: number;
  /** Parts that still failed after the retries: nothing was shown for them. */
  failedParts?: string[];
};
const read = <T>(id: string, file: string) =>
  JSON.parse(readFileSync(new URL(`data/ami/${id}/${file}`, EVALS), 'utf8')) as T;

// A change to a prompt or to the model means new outputs, so the old ones are not reused.
const promptsDir = new URL('../prompts/', import.meta.url);
const fingerprint = createHash('sha1')
  // The analysis code too: a schema or a limit changes the output as much as a prompt does.
  .update(
    ['analyze.ts', 'actions.ts', 'decisions.ts']
      .map((f) => readFileSync(new URL(f, import.meta.url)))
      .join(),
  )
  .update(
    readdirSync(promptsDir)
      .sort()
      .map((f) => readFileSync(new URL(f, promptsDir)))
      .join(),
  )
  .update(JSON.stringify(env.LLM))
  .digest('hex')
  .slice(0, 8);
// Judges the outputs of an earlier run again, with the judge of this one.
const cacheKey = process.env.EVAL_FINGERPRINT ?? fingerprint;
const cacheDir = new URL('data/out/', EVALS);
mkdirSync(cacheDir, { recursive: true });

const RETRIES = 3;
async function generate(id: string): Promise<Output> {
  let retried = 0;
  let failedParts: Part[] = [];
  const cache = new URL(`${id}-${cacheKey}.json`, cacheDir);
  if (!args.fresh && existsSync(cache)) return JSON.parse(readFileSync(cache, 'utf8')) as Output;

  const lines = read<Utterance[]>(id, 'transcript.json');
  const [meeting] = await db
    .insert(meetings)
    .values({ workspaceId, title: id, status: 'analyzing' })
    .returning();
  const ids = { workspaceId, meetingId: meeting!.id };
  await db.insert(processingJobs).values({ ...ids, stage: 'analyze', status: 'active' });
  const people = await db
    .insert(speakers)
    .values(
      [...new Set(lines.map((l) => l.speaker))].map((s) => ({ ...ids, label: `Speaker ${s}` })),
    )
    .returning();
  const speakerOf = new Map(people.map((p) => [p.label.slice(-1), p.id]));
  for (let i = 0; i < lines.length; i += 500) {
    await db.insert(transcriptSegments).values(
      lines.slice(i, i + 500).map((l) => ({
        ...ids,
        speakerId: speakerOf.get(l.speaker),
        startMs: l.startMs,
        endMs: l.endMs,
        text: l.text,
      })),
    );
  }

  const started = Date.now();
  const llm = llmFromEnv(env, db);
  const embed = ollamaEmbedder(env.OLLAMA_URL);
  const run = (data: { workspaceId: string; meetingId: string; part?: Part }) =>
    analyzeStage({ db, llm, embed })(data, new AbortController().signal, {
      done: {},
      save: async () => {},
    });
  await run(ids);
  // A part that fails is not an error of the stage, and a person would press Retry. So does this:
  // a meeting scored on a part that never ran would look like a model that found nothing.
  for (let round = 1; ; round++) {
    const jobs = await db
      .select()
      .from(processingJobs)
      .where(eq(processingJobs.meetingId, ids.meetingId));
    const failed = PARTS.filter((p) => jobs.find((j) => j.stage === p)?.status === 'failed');
    if (!failed.length) break;
    const why = jobs
      .filter((j) => failed.includes(j.stage as Part))
      .map((j) => `${j.stage}: ${j.error}`);
    if (round > RETRIES) {
      // Counted against the model, as a person would see nothing for these parts.
      failedParts = failed;
      console.log(`${id}: ${failed.join(', ')} failed ${RETRIES} retries (${why[0]})`);
      break;
    }
    console.log(`${id}: retrying ${failed.join(', ')} (${why[0]})`);
    retried += failed.length;
    // Only a rate limit gets better with waiting: provider limits count per minute.
    if (why.some((w) => w.includes('429'))) await new Promise((done) => setTimeout(done, 65_000));
    for (const part of failed) await run({ ...ids, part });
  }
  const seconds = Math.round((Date.now() - started) / 1000);

  // The newest version of each, as the page shows.
  const items = await db.select().from(actionItems).where(eq(actionItems.meetingId, ids.meetingId));
  const newest = Math.max(...items.map((i) => i.version));
  const [summary] = await db
    .select()
    .from(summaries)
    .where(eq(summaries.meetingId, ids.meetingId))
    .orderBy(desc(summaries.version))
    .limit(1);
  const content = summary?.content as
    { tldr: string; topics: { title: string }[]; overview: string } | undefined;
  const shown = items.filter((i) => i.version === newest && i.verified);
  const output: Output = {
    // Only what a person would see: the grounding check hides the rest.
    actions: shown.map((i) => i.task),
    quotes: shown.map((i) => i.evidenceQuote ?? ''),
    unverified: items.filter((i) => i.version === newest && !i.verified).length,
    retried,
    failedParts,
    summary: content && {
      tldr: content.tldr,
      topics: content.topics.map((t) => t.title),
      overview: content.overview,
    },
    seconds,
  };
  writeFileSync(cache, JSON.stringify(output, null, 1));
  return output;
}

// ---- the judge -------------------------------------------------------------------------

const judge = createLlm({
  adapters: {
    extract: groqAdapter(env.GROQ_API_KEY, JUDGE_MODEL),
    summary: groqAdapter(env.GROQ_API_KEY, JUDGE_MODEL),
  },
  record: async () => null,
});
const ask = <T extends z.ZodType>(
  promptVersion: string,
  system: string,
  prompt: string,
  schema: T,
) =>
  judge
    .generateStructured('summary', { workspaceId: 'eval', promptVersion, system, prompt, schema })
    .then((r) => r.data);

const numbered = (items: string[]) => items.map((t, i) => `${i + 1}. ${t}`).join('\n');

/** Which extracted items say what a reference action says. Counted on both sides. */
async function matchActions(extracted: string[], reference: string[]) {
  if (!extracted.length || !reference.length) return { precise: 0, found: 0 };
  const answer = await ask(
    'judge-match.v1',
    'You compare two lists of action items from the same meeting. An extracted item matches a ' +
      'reference item if it is the same commitment: the same work, even if worded differently or ' +
      'with a different level of detail. Being on the same topic is not enough. One item may match ' +
      'several on the other side. Answer with the pairs that match.',
    `Extracted:\n${numbered(extracted)}\n\nReference:\n${numbered(reference)}`,
    z.object({
      matches: z.array(z.object({ extracted: z.number().int(), reference: z.number().int() })),
    }),
  );
  const valid = answer.matches.filter(
    (m) =>
      m.extracted >= 1 &&
      m.extracted <= extracted.length &&
      m.reference >= 1 &&
      m.reference <= reference.length,
  );
  return {
    precise: new Set(valid.map((m) => m.extracted)).size,
    found: new Set(valid.map((m) => m.reference)).size,
  };
}

/** How many items have a quote that really shows the commitment, not just any line of the meeting. */
async function supported(tasks: string[], quotes: string[]) {
  if (!tasks.length) return 0;
  const answer = await ask(
    'judge-support.v2',
    'Each numbered item is an action item with the words from the meeting it was taken from. ' +
      'An item is supported if those words show someone committing to do that task, or being ' +
      'asked to and accepting. Not supported: greetings, acknowledgements ("mm-hmm", "okay"), ' +
      'words about something else, or a task that is only loosely related to the words. ' +
      'Give a verdict for every item.',
    tasks.map((t, i) => `${i + 1}. Task: ${t}\n   Words: "${quotes[i]}"`).join('\n'),
    // A list of numbers was sometimes answered with the wrong type; one verdict per item is clearer.
    z.object({ verdicts: z.array(z.object({ item: z.number().int(), supported: z.boolean() })) }),
  );
  return new Set(
    answer.verdicts
      .filter((v) => v.supported && v.item >= 1 && v.item <= tasks.length)
      .map((v) => v.item),
  ).size;
}

/** The summary's opening repeats four words in a row of the prompt's own instruction for it. */
const instruction = readFileSync(
  new URL(
    readdirSync(promptsDir).find((f) => f.startsWith('summary-reduce.'))!,
    promptsDir,
  ),
  'utf8',
)
  .split('\n')
  .find((line) => line.startsWith('- tldr'))!;
const wordsOf = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ');
const runs = (text: string) => {
  const w = wordsOf(text);
  return new Set(w.slice(3).map((_, i) => w.slice(i, i + 4).join(' ')));
};
const echoes = (tldr: string) => [...runs(tldr)].some((run) => runs(instruction).has(run));

const score = z.number().int().min(1).max(5);
const RUBRIC = ['coverage', 'accuracy', 'brevity'] as const;
async function rate(summary: NonNullable<Output['summary']>, reference: string[]) {
  return ask(
    'judge-summary.v1',
    'You grade a meeting summary against a summary written by a person who attended. Score each ' +
      "from 1 to 5, and be strict: 3 is acceptable, 5 is as good as the person's.\n" +
      '- coverage: does it contain the important points of the reference? (1: almost none, 5: all)\n' +
      '- accuracy: does it avoid saying things the reference contradicts, or specifics the reference ' +
      'does not support? (1: several errors, 5: none)\n' +
      '- brevity: is it short and free of padding for what it says? (1: rambling, 5: tight)',
    `Reference:\n${reference.join(' ')}\n\nSummary to grade:\n${summary.tldr}\n${summary.topics.map((t) => `- ${t}`).join('\n')}\n${summary.overview}`,
    z.object({ coverage: score, accuracy: score, brevity: score }),
  );
}

// ---- run ---------------------------------------------------------------------------------

const admin = createDb(env.DATABASE_URL);
// Its own database, so that the meetings here never mix with real ones.
await admin.execute(sql`drop database if exists meetmind_eval with (force)`);
await admin.execute(sql`create database meetmind_eval`);
await admin.$client.end();
const url = new URL(env.DATABASE_URL);
url.pathname = '/meetmind_eval';
const db = createDb(url.href);
await migrate(db, {
  migrationsFolder: new URL('../../../packages/db/migrations', import.meta.url).pathname,
});
const [workspace] = await db.insert(workspaces).values({ name: 'Eval' }).returning();
const workspaceId = workspace!.id;

type Row = {
  id: string;
  split: 'dev' | 'heldout';
  extracted: number;
  unverified: number;
  reference: number;
  precise: number;
  found: number;
  summary: Record<(typeof RUBRIC)[number], number>;
  seconds: number;
  retried: number;
  failed: number;
  /** 1 if the summary repeats the prompt's instruction. */
  echoed: number;
  /** Items whose quote shows the commitment. */
  backed: number;
};
const rows: Row[] = [];
for (const { id, split } of chosen) {
  const labels = read<Labels>(id, 'labels.json');
  const output = await generate(id);
  const actions = args['summary-only']
    ? { precise: 0, found: 0 }
    : await matchActions(output.actions, labels.actions);
  const backed =
    output.quotes && !args['summary-only'] ? await supported(output.actions, output.quotes) : 0;
  // No summary was ever shown, so it has none of what a summary is for.
  const rating = output.summary
    ? await rate(output.summary, labels.abstract)
    : { coverage: 1, accuracy: 1, brevity: 1 };
  console.log(
    `${id} (${split}): ${output.actions.length} items, ${labels.actions.length} reference, ` +
      `${actions.precise} right, ${actions.found} found, ${backed} backed by their quote, summary ${RUBRIC.map((k) => rating[k]).join('/')}${output.failedParts?.length ? ` (failed: ${output.failedParts.join(', ')})` : ''}, ${output.seconds}s`,
  );
  // shortcut: a fixed pause keeps the judge under Groq's tokens-per-minute limit; read the
  // limit's headers if it ever needs to be faster.
  await new Promise((done) => setTimeout(done, 20_000));
  rows.push({
    id,
    split,
    extracted: output.actions.length,
    unverified: output.unverified,
    reference: labels.actions.length,
    ...actions,
    summary: rating,
    seconds: output.seconds,
    retried: output.retried,
    failed: output.failedParts?.length ?? 0,
    echoed: output.summary && echoes(output.summary.tldr) ? 1 : 0,
    backed,
  });
}
// The models that really answered, whatever the settings said.
const { rows: used } = await db.execute<{ model: string; prompt: string }>(
  sql`select distinct model, split_part(prompt_version, '.', 1) as prompt from llm_calls order by 1, 2`,
);
await db.$client.end();

const ratio = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 1000 : null);
const total = (set: Row[]) => {
  const sum = (f: (r: Row) => number) => set.reduce((s, r) => s + f(r), 0);
  return {
    meetings: set.length,
    // Over all items, so that a meeting with more items counts for more.
    precision: ratio(
      sum((r) => r.precise),
      sum((r) => r.extracted),
    ),
    recall: ratio(
      sum((r) => r.found),
      sum((r) => r.reference),
    ),
    summary: Object.fromEntries(
      RUBRIC.map((k) => [
        k,
        set.length ? Math.round((sum((r) => r.summary[k]) / set.length) * 100) / 100 : null,
      ]),
    ),
    unverifiedHidden: sum((r) => r.unverified),
    partsRetried: sum((r) => r.retried),
    partsFailed: sum((r) => r.failed),
    summariesEchoingPrompt: sum((r) => r.echoed),
    supported: ratio(
      sum((r) => r.backed),
      sum((r) => r.extracted),
    ),
  };
};

// Compared with a person's own scores, if they have written some.
const manualFile = new URL('manual-scores.json', EVALS);
const manual = existsSync(manualFile)
  ? (JSON.parse(readFileSync(manualFile, 'utf8')) as Record<
      string,
      Record<(typeof RUBRIC)[number], number>
    >)
  : {};
const both = rows.filter((r) => manual[r.id]);
const agreement = both.length
  ? {
      meetings: both.length,
      ...Object.fromEntries(
        RUBRIC.map((k) => [
          k,
          {
            meanAbsDiff:
              Math.round(
                (both.reduce((s, r) => s + Math.abs(r.summary[k] - manual[r.id]![k]), 0) /
                  both.length) *
                  100,
              ) / 100,
            within1: ratio(
              both.filter((r) => Math.abs(r.summary[k] - manual[r.id]![k]) <= 1).length,
              both.length,
            ),
          },
        ]),
      ),
    }
  : null;

writeFileSync(
  args.out,
  JSON.stringify(
    {
      system: {
        models: used.map((u) => `${u.model} (${u.prompt})`),
        promptFingerprint: fingerprint,
      },
      judge: `groq ${JUDGE_MODEL}`,
      dev: total(rows.filter((r) => r.split === 'dev')),
      heldout: total(rows.filter((r) => r.split === 'heldout')),
      judgeAgreement: agreement,
      rows,
    },
    null,
    1,
  ),
);
