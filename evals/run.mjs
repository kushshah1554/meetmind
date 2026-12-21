// pnpm eval [--only transcription|analysis|report]  (report only rewrites the table from the last results)
// Fetches the AMI data, runs the evals and writes evals/results/<date>.json and .md.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const root = new URL('..', import.meta.url).pathname;
const { values } = parseArgs({ options: { only: { type: 'string' } } });
const wants = (name) => !values.only || values.only === name;
const tmp = join(tmpdir(), `meetmind-eval-${process.pid}`);
mkdirSync(tmp, { recursive: true });
const run = (command, args, cwd = root) => execFileSync(command, args, { cwd, stdio: 'inherit' });

run('python3', ['evals/prepare_ami.py']);
let transcription, analysis;
if (wants('transcription')) {
  run(
    'uv',
    ['run', 'python', '../../evals/transcription.py', join(tmp, 'wer.json')],
    `${root}services/transcriber`,
  );
  transcription = JSON.parse(readFileSync(join(tmp, 'wer.json'), 'utf8'));
}
if (wants('analysis')) {
  run('pnpm', ['--filter', '@meetmind/worker', 'eval', '--', '--out', join(tmp, 'analysis.json')]);
  analysis = JSON.parse(readFileSync(join(tmp, 'analysis.json'), 'utf8'));
}

const date = new Date().toISOString().slice(0, 10);
const outDir = `${root}evals/results`;
mkdirSync(outDir, { recursive: true });
// Running one part leaves the other as it was last measured.
const latest = readdirSync(outDir)
  .filter((f) => f.endsWith('.json'))
  .sort()
  .at(-1);
const before = latest ? JSON.parse(readFileSync(`${outDir}/${latest}`, 'utf8')) : {};
transcription ??= before.transcription;
analysis ??= before.analysis;
writeFileSync(`${outDir}/${date}.json`, JSON.stringify({ date, transcription, analysis }, null, 1));

const pct = (x) => (x == null ? 'n/a' : `${(x * 100).toFixed(1)}%`);
const md = [`# Eval results, ${date}`, ''];
if (transcription) {
  md.push(
    `## Transcription`,
    '',
    `${transcription.meetings.length} AMI meetings, the first 10 minutes of each (${transcription.audioSeconds / 60} min of audio). Lower WER is better; RTF is processing time divided by audio time.`,
    '',
    '| Model | Where | WER | RTF |',
    '| --- | --- | --- | --- |',
    ...Object.entries(transcription.models).map(
      ([name, m]) => `| ${name} | ${m.where} | ${pct(m.wer)} | ${m.rtf} |`,
    ),
    '',
  );
}
if (analysis) {
  const row = (name, s) =>
    `| ${name} | ${s.meetings} | ${pct(s.precision)} | ${pct(s.recall)} | ${s.summary.coverage} | ${s.summary.accuracy} | ${s.summary.brevity} |`;
  md.push(
    `## Action items and summaries`,
    '',
    `Models used: ${analysis.system.models.join(', ')}. Judge: ${analysis.judge}.`,
    '',
    '| Meetings | N | Action item precision | Action item recall | Summary coverage | Summary accuracy | Summary brevity |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    row('dev', analysis.dev),
    row('held out', analysis.heldout),
    '',
    analysis.judgeAgreement
      ? `Judge against your own scores on ${analysis.judgeAgreement.meetings} meetings: ` +
          ['coverage', 'accuracy', 'brevity']
            .map(
              (k) =>
                `${k} off by ${analysis.judgeAgreement[k].meanAbsDiff} on average (${pct(analysis.judgeAgreement[k].within1)} within 1 point)`,
            )
            .join('; ') +
          '.'
      : 'Judge agreement with a person: not measured yet (add evals/manual-scores.json).',
    '',
  );
}
if (!analysis) {
  md.push(
    '## Action items and summaries',
    '',
    'Not measured yet. See "Running the analysis eval" in evals/README.md.',
    '',
  );
}
writeFileSync(`${outDir}/${date}.md`, md.join('\n'));
console.log(`\n${md.join('\n')}\nwritten to evals/results/${date}.{json,md}`);
