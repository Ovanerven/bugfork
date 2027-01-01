// Makes index.html from site/src and the recorded benchmark runs. Run it from the repo root: node site/build.mjs [repeat] [--diagnosis]
// repeat: the first run of each bug to show, 1 by default. A pair with a `note`, in which Bugfork did not work fully,
// makes way for the next pair without one, whoever was faster. The other pairs of the bug stay on the page as times.
// --diagnosis: in these runs Claude already got what Bugfork found
// by itself. Without it, the page says that Claude did not have that yet.
// Times and results come from infra/bench/runs.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { render } from './src/render.mjs';

const args = process.argv.slice(2), diagnosis = args.includes('--diagnosis');
const dir = 'infra/bench/runs/', repeat = Number(args.find((a) => a !== '--diagnosis') ?? 1);
if (!Number.isInteger(repeat)) throw new Error('The repeat has to be a number');
const json = (f) => JSON.parse(readFileSync(f, 'utf8'));
const side = (bug, arm, n) => { const { solved, seconds, at } = json(`${dir}${bug}-${n}-${arm}.json`); return { solved, seconds, at }; };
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
  finds, sum, about: about.map((t) => `<li>${t}</li>`).join('\n'), list, style: src('style.css'), open: src('open.js'),
  icon: 'data:image/svg+xml,' + encodeURIComponent(src('mark.svg')),
  logo: readFileSync('assets/bugfork-logo-light.svg', 'utf8').replaceAll('#101a2b', '#000').replace('<svg ', '<svg class="logo" ').trim(),
};
writeFileSync('site/index.html', src('page.html').replace(/\{\{(\w+)\}\}/g, (_, name) => { if (!(name in parts)) throw new Error(`No ${name}`); return parts[name]; }));
console.log(runs.map(([b, r]) => `${b} with ${r.with.seconds}s without ${r.without.seconds}s`).join('\n'));
