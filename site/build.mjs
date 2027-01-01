// Makes index.html from site/src and the recorded benchmark runs. Run it from the repo root: node site/build.mjs [repeat] [--diagnosis]
// repeat: the first run of each bug to show, 1 by default. A pair with a `note`, in which Bugfork did not work fully,
// makes way for the next pair without one, whoever was faster. The other pairs of the bug stay on the page as times.
// --diagnosis: in these runs Claude already got what Bugfork found
// by itself. Without it, the page says that Claude did not have that yet.
// Steps, times and results come from infra/bench/runs. Only the short name of each kind of step is ours.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { render } from './src/render.mjs';

const args = process.argv.slice(2), diagnosis = args.includes('--diagnosis');
const dir = 'infra/bench/runs/', repeat = Number(args.find((a) => a !== '--diagnosis') ?? 1);
if (!Number.isInteger(repeat)) throw new Error('The repeat has to be a number');
const json = (f) => JSON.parse(readFileSync(f, 'utf8'));
const clean = (s) => s.replace(/^(\s*cd <bench>\/\w+\/app\s*[;\n&]+\s*)+/, '').replace(/<bench>\/\w+\/(app|tmp)\//g, '').replace(/\s+/g, ' ').trim();
const cut = (s, n = 110) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

/** The result text that a Bugfork tool gave. Transcripts shorten long answers, so this looks for single fields. */
const field = (text, name) => text.match(new RegExp(`\\\\?"${name}\\\\?":(?:\\\\?"(.*?)\\\\?"|(\\w+))`))?.slice(1).find((x) => x !== undefined);
const answers = { capsule_fork: 'machineId', capsule_replay: 'reproduced', capsule_verify: 'passed' };

const steps = (lines) => lines.flatMap((d, i) => {
  if (d.type !== 'call' || d.tool === 'ToolSearch') return [];
  const tool = d.tool.replace('mcp__bugfork__', ''), x = d.input, next = lines[i + 1];
  const mine = answers[tool]
    ? lines.slice(i + 1).find((a) => a.type === 'answer' && field(a.text, answers[tool]) !== undefined && (tool !== 'capsule_replay' || field(a.text, 'passed') === undefined))
    : next;
  // Calls made together are logged when the last one is done, so then only the check's own time is right.
  const together = lines[i - 1]?.type === 'call' || next?.type === 'call';
  const took = tool === 'capsule_verify' ? field(mine.text, 'ms') / 1000 : together ? 0 : mine.s - d.s;
  const step = (kind, text, code) => [{ s: d.s, ...(took >= 0.05 && { took: +took.toFixed(1) }), kind, text: cut(text), ...(code && { code: 1 }) }];
  switch (tool) {
    case 'capsule_list': return step('Bugfork', 'List the saved failures');
    case 'capsule_show': return step('Bugfork', 'Read what the saved failure needs');
    case 'capsule_fork': return step('Fork', 'Make a copy of the failing machine');
    case 'capsule_replay': return step('Replay', field(mine.text, 'reproduced') === 'true' ? `The request fails with ${field(mine.text, 'status')}, as in production` : `The request answers ${field(mine.text, 'status')}`);
    case 'capsule_verify': return step('Check', field(mine.text, 'passed') === 'true' ? `Passed. The request answers ${field(mine.text, 'status')}` : `Failed. The request answers ${field(mine.text, 'status')}`);
    case 'capsule_apply': case 'capsule_write': return step('Edit', 'Put the fix in the copy of the machine');
    case 'capsule_diff': return step('Bugfork', 'Get the changes');
    case 'capsule_exec': return step('In the VM', clean(x.argv[0] === 'sh' ? x.argv[2] : x.argv.join(' ')), true);
    case 'Read': return step('Read', clean(x.file_path), true);
    case 'Grep': return step('Read', `Search for ${x.pattern}`);
    case 'Edit': case 'Write': return step(tool, clean(x.file_path), true);
    case 'Bash': return x.description ? step('Shell', x.description) : step('Shell', clean(x.command), true);
    default: throw new Error(`Unknown tool ${d.tool}`);
  }
});

const side = (bug, arm, n) => {
  const f = `${dir}${bug}-${n}-${arm}`, r = json(f + '.json');
  const lines = readFileSync(f + '.jsonl', 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  return { void: r.void, solved: r.solved, seconds: r.seconds, pass: r.secondsToFirstPass, end: lines.at(-1).s, at: r.at, steps: steps(lines) };
};
const pairs = {};
for (const file of readdirSync(dir)) {
  const [, bug, n] = file.match(/^(.+)-(\d+)-with\.json$/) ?? [];
  if (!bug || n < repeat || !existsSync(`${dir}${bug}-${n}-without.json`)) continue;
  const [a, b] = ['with', 'without'].map((arm) => json(`${dir}${bug}-${n}-${arm}.json`));
  if (!a.void && !b.void) (pairs[bug] ??= []).push({ n: Number(n), with: a.seconds, without: b.seconds, solved: a.solved && b.solved, ...(a.note && { note: 1 }) });
}
const runs = Object.entries(pairs).map(([bug, all]) => {
  all.sort((a, b) => a.n - b.n);
  const shown = all.find((p) => !p.note) ?? all[0], others = all.filter((p) => p !== shown);
  return [bug, { with: side(bug, 'with', shown.n), without: side(bug, 'without', shown.n), ...(others.length && { others }) }];
}).sort((a, b) => a[1].with.at.localeCompare(b[1].with.at));
if (!runs.length) throw new Error(`No finished pairs for repeat ${repeat}`);

// What Bugfork found by itself. found.json has the short text, infra/trace/results the code and the times.
const found = existsSync('infra/bench/found.json') ? json('infra/bench/found.json') : {};
for (const [bug, f] of Object.entries(found)) {
  const file = `infra/trace/results/${bug}.json`;
  if (!existsSync(file)) continue;
  const d = json(file).diagnosis, at = d.cause ?? d.where, c = d.cause;
  f.ms = d.ms;
  if (f.where.endsWith(`:${at.line}`) && at.code?.length < 160 && !at.code.startsWith('!function')) f.code = at.code;
  const changed = c && d.tries.find((t) => t.fixed && t.variable === c.variable && t.line === c.line);
  if (changed && d.untouched.sameError) f.proof = { variable: c.variable, rows: [[c.failing, d.untouched], [c.working, changed]].map(([value, x]) => ({ value, status: x.status, ms: x.ms })) };
}

// One file with everything in it, so that it also works when only index.html is opened.
const src = (f) => readFileSync('site/src/' + f, 'utf8'), data = Object.fromEntries(runs);
const { finds, sum, about, list } = render({ runs: data, found, runsHadDiagnosis: diagnosis });
const parts = {
  finds, sum, about: about.map((t) => `<li>${t}</li>`).join('\n'), list, style: src('style.css'), play: src('play.js'),
  icon: 'data:image/svg+xml,' + encodeURIComponent(src('mark.svg')),
  logo: readFileSync('assets/bugfork-logo-light.svg', 'utf8').replaceAll('#101a2b', '#000').replace('<svg ', '<svg class="logo" ').trim(),
  runs: JSON.stringify(data).replaceAll('<', '\\u003c'),
};
writeFileSync('site/index.html', src('page.html').replace(/\{\{(\w+)\}\}/g, (_, name) => { if (!(name in parts)) throw new Error(`No ${name}`); return parts[name]; }));
console.log(runs.map(([b, r]) => `${b} with ${r.with.seconds}s without ${r.without.seconds}s`).join('\n'));
