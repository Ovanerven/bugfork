// Makes index.html from site/src and the recorded benchmark runs. Run it from the repo root: node site/build.mjs
// The numbers come from infra/bench/results.json, which `bench.mjs results` writes. Until that file is there, they come
// from infra/bench/runs and the page calls them provisional. The steps of a session always come from infra/bench/runs.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { render } from './src/render.mjs';

const dir = 'infra/bench/runs/';
const json = (f) => JSON.parse(readFileSync(f, 'utf8'));
const clean = (s) => s.replace(/^(\s*cd <bench>\/\w+\/app\s*[;\n&]+\s*)+/, '').replace(/<bench>\/\w+\/(app|tmp)\//g, '').replace(/\s+/g, ' ').trim();
const cut = (s, n = 110) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

/** The result text that a Bugfork tool gave. Transcripts shorten long answers, so this looks for single fields. */
const field = (text, name) => text.match(new RegExp(`\\\\?"${name}\\\\?":(?:\\\\?"(.*?)\\\\?"|(\\w+))`))?.slice(1).find((x) => x !== undefined);
/** Tools that do something in the copy of the machine, and not only read the saved record. */
const inVm = /^capsule_(fork|replay|verify|apply|write|diff|exec)$/;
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
  const step = (kind, text, code) => [{ s: d.s, ...(took >= 0.05 && { took: +took.toFixed(1) }), kind, text: cut(text), ...(inVm.test(tool) && { vm: 1 }) }];
  switch (tool) {
    case 'capsule_list': return step('Bugfork', 'List the saved failures');
    case 'capsule_show': return step('Bugfork', 'Read what the saved failure needs');
    case 'capsule_fork': return step('Fork', 'Make a copy of the failing machine');
    case 'capsule_replay': return step('Replay', field(mine.text, 'reproduced') === 'true' ? `The request fails with ${field(mine.text, 'status')}, as in production` : `The request answers ${field(mine.text, 'status')}`);
    case 'capsule_verify': return step('Check', field(mine.text, 'passed') === 'true' ? `Passed. The request answers ${field(mine.text, 'status')}` : `Failed. The request answers ${field(mine.text, 'status')}`);
    case 'capsule_apply': case 'capsule_write': return step('Edit', 'Put the fix in the copy of the machine');
    case 'capsule_diff': return step('Bugfork', 'Get the changes');
    case 'capsule_exec': return step('In the VM', clean(x.argv[0] === 'sh' ? x.argv[2] : x.argv.join(' ')), true);
    case 'capsule_read': return step('Bugfork', `Read ${x.path ?? 'a file'} in the copy of the machine`);
    case 'TaskStop': return step('Shell', 'Stop a background command');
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
// Versions whose runs do not count as the result: an older Bugfork, and runs that could open Bugfork's code in the image.
const PROVISIONAL = ['6318583', '592431e'];
const file = 'infra/bench/results.json', ready = existsSync(file);
const all = ready ? json(file).runs : readdirSync(dir).filter((f) => /-\d+-(with|without)\.json$/.test(f)).map((f) => json(dir + f));
const version = ready ? json(file).rulesCommit : all.find((r) => r.repeat > 0)?.rulesCommit;
const provisional = !ready || PROVISIONAL.includes(version);
const median = (list) => { const s = [...list].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** Per bug: the median of its pairs. A pair with a note, in which Bugfork did not work fully, counts only when there is no other. */
const results = {}, runs = {};
for (const { bug } of json('infra/bench/bugs.json')) {
  const of = (arm, repeat) => all.find((r) => r.bug === bug && r.arm === arm && r.repeat === repeat && !r.void);
  const pairs = [...new Set(all.filter((r) => r.bug === bug && r.repeat > 0).map((r) => r.repeat))].sort((a, b) => a - b)
    .map((n) => ({ n, with: of('with', n), without: of('without', n) })).filter((p) => p.with && p.without);
  if (!pairs.length) continue;
  const good = pairs.some((p) => !p.with.note) ? pairs.filter((p) => !p.with.note) : pairs;
  const sum = (arm) => ({ ...Object.fromEntries(['seconds', 'usd'].map((k) => [k, median(good.map((p) => p[arm][k]))])), solved: good.filter((p) => p[arm].solved).length, pass: median(good.map((p) => p[arm].secondsToFirstPass)),
    low: Math.min(...good.map((p) => p[arm].seconds)), high: Math.max(...good.map((p) => p[arm].seconds)) });
  results[bug] = { pairs: good.length, with: sum('with'), without: sum('without'), others: pairs.filter((p) => !good.includes(p)).map((p) => ({ with: p.with.seconds, without: p.without.seconds })) };
  // The session to draw: the first of these pairs, when its recording is here and is the same run.
  const shown = good.find((p) => ['with', 'without'].every((arm) => { const f = `${dir}${bug}-${p.n}-${arm}.json`; return existsSync(f) && existsSync(f + 'l') && json(f).seconds === p[arm].seconds; }));
  if (shown) runs[bug] = { n: shown.n, with: side(bug, 'with', shown.n), without: side(bug, 'without', shown.n) };
}
const counted = all.filter((r) => r.repeat > 0 && !r.void), searches = (ready ? counted : counted.filter((r) => r.capsule).map((r) => ({ diagnoseMs: r.capsule.ms.diagnose }))).filter((r) => r.diagnoseMs).map((r) => r.diagnoseMs + (r.otherSearchMs ?? 0));

// What Bugfork found by itself. found.json has the short text, infra/trace/results the code and the times.
const found = existsSync('infra/bench/found.json') ? json('infra/bench/found.json') : {};
for (const [bug, f] of Object.entries(found)) {
  const file = `infra/trace/results/${bug}.json`;
  if (!existsSync(file)) continue;
  // A later run found a cause that the first one did not.
  const later = `infra/trace/again/${bug}.json`, first = json(file).diagnosis;
  const d = !first.cause && existsSync(later) && json(later).diagnosis?.cause ? json(later).diagnosis : first, at = d.cause ?? d.where, c = d.cause;
  f.ms = d.ms; f.cause ??= c && c.variable;
  // Save and fork of the paused request, from the same run as the copies.
  if (d.paused && d.untouched) f.vm = { save: d.paused.saveMs, fork: d.untouched.forkMs };
  if (f.where.endsWith(`:${at.line}`) && at.code?.length < 160 && !at.code.startsWith('!function')) f.code = at.code;
  const changed = c && d.tries.find((t) => t.fixed && t.variable === c.variable && t.line === c.line);
  if (changed && d.untouched.sameError) f.proof = { variable: c.variable, rows: [[c.failing, d.untouched], [c.working, changed]].map(([value, x]) => ({ value, status: x.status, ms: x.ms })) };
}

// The VM times of every bug. Rebuild: from the record that comes in until the same error is there.
const vms = Object.fromEntries(json('infra/bench/bugs.json').map(({ bug }) => {
  const file = [`infra/trace/results/${bug}.json`, `infra/trace/neighbours/${bug}.json`].find((f) => existsSync(f)), steps = json(file).timeline;
  const first = (step) => steps.find((t) => t.step === step)?.ms;
  return [bug, { rebuild: steps.slice(0, steps.findIndex((t) => t.step === 'verify') + 1).filter((t) => t.step !== 'image').reduce((n, t) => n + t.ms, 0), save: found[bug]?.vm?.save ?? first('capture'), fork: found[bug]?.vm?.fork ?? first('fork') ?? null }];
}));

// One file with everything in it, so that it also works when only index.html is opened.
const src = (f) => readFileSync('site/src/' + f, 'utf8');
const days = counted.map((r) => r.at).filter(Boolean).sort();
const { total34, sum34, checks34, byGroup, finds, notice, about, list, search } = render({ results, runs, found, vms, provisional, searches, days: days.length ? days : [json(file).measuredAt],
  space: json('infra/trace/space/luxon-tamil.json'), zones: json('infra/trace/neighbours/umami.json'), order: json('infra/bench/bugs.json').map((b) => b.bug), boxd: json('infra/bench/results-boxd-claude-sonnet-5-6.json'), hardRuns: json('infra/bench/results-hard.json').runs });
// The picture on top: the diagnosis of RSSHub, with its real times.
const shown = json('infra/trace/results/rsshub.json'), { paused, untouched, tries } = shown.diagnosis, grown = tries.find((t) => t.fixed);
const secs = (ms) => `${(ms / 1000).toFixed(1)} s`, real = { start: shown.timeline.find((t) => t.step === 'boot').ms, save: paused.saveMs, copy: grown.forkMs, fail: untouched.ms, work: grown.ms, search: shown.diagnosis.ms };
const parts = {
  ...Object.fromEntries(Object.entries(real).flatMap(([k, ms]) => [[k + 'Ms', ms], [k + 'S', ms > 10000 ? `${Math.round(ms / 1000)} s` : secs(Math.round(ms / 100) * 100)]])), picture: src('picture.js'),
  total34, sum34, checks34, byGroup, finds, notice, search, about: about.map((t) => `<li>${t}</li>`).join('\n'), list, style: src('style.css'), open: src('open.js'), play: src('play.js'),
  // The player needs only the time and the text of each step.
  runs: JSON.stringify(Object.fromEntries(Object.entries(runs).map(([b, r]) => [b, Object.fromEntries(['with', 'without'].map((k) => [k, { pass: r[k].pass, end: r[k].end, steps: r[k].steps.map((x) => [x.s, x.text]) }]))]))).replaceAll('<', '\\u003c'),
  icon: 'data:image/svg+xml,' + encodeURIComponent(src('mark.svg')),
  logo: readFileSync('assets/bugfork-logo-light.svg', 'utf8').replaceAll('#101a2b', '#000').replace('<svg ', '<svg class="logo" ').trim(),
};
writeFileSync('site/index.html', src('page.html').replace(/\{\{(\w+)\}\}/g, (_, name) => { if (!(name in parts)) throw new Error(`No ${name}`); return parts[name]; }));
console.log(`${provisional ? 'PROVISIONAL' : 'FINAL'}, ${Object.keys(results).length} of 20 bugs, from ${ready ? file : dir}`);
for (const [b, r] of Object.entries(results)) console.log(`${b}: with ${r.with.seconds}s, without ${r.without.seconds}s, ${r.pairs} pair(s), ${runs[b] ? 'session shown' : 'no recording'}`);
