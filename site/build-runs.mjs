// Writes runs.js from the recorded benchmark runs. Run it from the repo root: node site/build-runs.mjs [repeat] [--diagnosis]
// repeat: which run of each bug to show, 1 by default. --diagnosis: in these runs Claude already got what Bugfork found
// by itself. Without it, the page says that Claude did not have that yet.
// Steps, times and results come from infra/bench/runs. Only the short name of each kind of step is ours.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';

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

const side = (bug, arm) => {
  const f = `${dir}${bug}-${repeat}-${arm}`, r = json(f + '.json');
  const lines = readFileSync(f + '.jsonl', 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  return { void: r.void, solved: r.solved, seconds: r.seconds, pass: r.secondsToFirstPass, end: lines.at(-1).s, at: r.at, steps: steps(lines) };
};
const names = readdirSync(dir).filter((f) => f.endsWith(`-${repeat}-with.json`)).map((f) => f.replace(`-${repeat}-with.json`, '')).filter((b) => existsSync(`${dir}${b}-${repeat}-without.json`));
const runs = names.map((bug) => [bug, { with: side(bug, 'with'), without: side(bug, 'without') }])
  .filter(([, r]) => !r.with.void && !r.without.void).sort((a, b) => a[1].with.at.localeCompare(b[1].with.at));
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
writeFileSync('site/runs.js', `// Made by build-runs.mjs from infra/bench/runs. Do not edit.\nconst runs = {\n${runs.map(([b, r]) => `${JSON.stringify(b)}: ${JSON.stringify(r)}`).join(',\n')}\n};\nconst runsHadDiagnosis = ${diagnosis};\nconst found = ${JSON.stringify(found)};\n`);
console.log(runs.map(([b, r]) => `${b} with ${r.with.seconds}s without ${r.without.seconds}s`).join('\n'));
