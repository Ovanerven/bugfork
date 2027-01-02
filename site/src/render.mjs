// Turns the data into HTML, once, when the page is built. The page needs no script to show it.
import { bugs, gh } from './bugs.mjs';
import { hard } from './hard.mjs';

export function render({ results, runs, found, vms, provisional, searches, days, space, zones, order, boxd }) {
const esc = t => String(t).replace(/[&<>"']/g, c => `&#${c.charCodeAt()};`);
const clock = x => { const s = Math.round(x); return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`; };
const sec = ms => `${(Math.round(ms / 100) / 10).toFixed(1)} s`;
const sides = [['with', 'With Bugfork'], ['without', 'Without']];
// The order of the benchmark, with the bugs that have a result first.
const rank = b => order.indexOf(b.dir) + (results[b.dir] ? 0 : 100);
const sorted = [...bugs].sort((a, b) => rank(a) - rank(b));

const done = Object.values(results), n = f => done.filter(f).length;
const less = n(r => r.with.seconds < r.without.seconds), more = n(r => r.with.seconds > r.without.seconds), same = done.length - less - more;
const day = at => new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const when = day(days[0]) === day(days.at(-1)) ? `on ${day(days[0])}` : `from ${day(days[0])} to ${day(days.at(-1))}`;
const total = (k, f) => `${done.reduce((t, r) => t + r[k][f], 0)} of ${done.reduce((t, r) => t + r.pairs, 0)}`;
const most = Math.max(...done.map(r => r.pairs));
const tested = Object.values(found), lines = tested.filter(f => f.where).length, proven = tested.filter(f => f.cause).length;
const finds = `Before your agent starts, Bugfork finds the line where the error first shows up, without AI. It did that for ${lines} of ${tested.length} tested bugs. For ${proven} it also proved the cause, by changing one thing in a paused copy of the request.`;
const raced = Object.values(runs), mid = list => { const v = [...list].sort((a, b) => a - b), m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
const first = arm => Math.round(mid(raced.map(r => r[arm].pass))), sooner = raced.filter(r => r.with.pass < r.without.pass).length, spent = arm => done.reduce((t, r) => t + r[arm].usd, 0);
const fixedAll = done.every(r => r.with.solved === r.pairs && r.without.solved === r.pairs);
const sum = `We rebuilt 20 bugs from public GitHub issues. Claude Code gets the same prompt twice at the same moment, once with Bugfork and once without.${done.length === 20 && raced.length === 20 && fixedAll ? ` Both fixed all 20. With Bugfork, the first working fix came sooner on <b>${sooner} of 20</b>, typically after <b>${first('with')} seconds</b> instead of ${first('without')}. It cost ${Math.round((spent('with') / spent('without') - 1) * 100)}% more.${searches.length ? ` Bugfork’s own search runs before the clock starts, and took ${Math.round(Math.min(...searches) / 1000)} to ${Math.round(Math.max(...searches) / 1000)} seconds per bug.` : ''}` : ` ${done.length} of 20 have a result so far.`}`;
const notice = provisional ? '<p class="notice"><b>Provisional numbers.</b> The image that both sides got also held Bugfork’s own code for replaying a failure, and Claude without Bugfork opened it. We are measuring all bugs again without that code.</p>' : '';
const about = [
  `${most > 1 ? `These are the middle values of up to ${most} runs per bug and side` : 'These are single runs, one per bug and side'}, ${when}. ${most > 1 ? '' : 'Another run gives other times, so small differences say little.'}`,
  `Runs fixed with Bugfork: ${total('with', 'solved')}. Without: ${total('without', 'solved')}. With Bugfork took less time on ${less} bugs, more on ${more} and the same on ${same}.`,
  `Both sides got the same complaint, error log, code and production versions, and both could use Docker. The model was claude-opus-5-6. <a href="https://github.com/Ovanerven/bugfork/blob/main/infra/bench/prompt.txt">Read the prompt</a>`,
  `The clock starts when the prompt is sent and ends at the final answer. Bugfork has already rebuilt the failure and searched for the cause by then.${searches.length ? ` That search took ${Math.round(Math.min(...searches) / 1000)} to ${Math.round(Math.max(...searches) / 1000)} seconds per bug.` : ''}`,
  `The cost is at API prices, as Claude Code reports it. A question mark is a run that was stopped at the time limit, so Claude Code never reported its cost.`,
  ...Object.entries(results).flatMap(([dir, r]) => r.others.map(o => `We ran ${bugs.find(b => b.dir === dir).name} another time: ${clock(o.with)} with Bugfork and ${clock(o.without)} without. There Bugfork could not finish its search for the cause, so Claude did not have it, and the table leaves that pair out.`)),
  `Before this we ran seven pairs with an earlier version that could not find causes yet. With Bugfork took less time on 4, more on 2 and the same on 1. <a href="https://github.com/Ovanerven/bugfork/blob/main/infra/bench/results-6318583.json">See those times</a>`,
  `For ${bugs.filter(b => b.local).map(b => b.name).join(' and ')}, Bugfork did not find the environment to be the cause. We checked the working case on our own computer.`,
  `We tried every fix afterwards in a new copy of the failing machine.`,
  `We built the search for the cause while we tried it on these same bugs, so they are not unseen ones.`,
];

const usd = x => `$${x.toFixed(2)}`;
const numbers = r => [['pass', clock], ['seconds', clock], ['usd', usd]].map(([k, show], i) => sides.map(([arm], j) => {
  const x = r[arm], y = r[j ? 'with' : 'without'];
  if (x[k] == null) return `<span class="n c${i + 1} ${arm}">?</span>`;
  return `<span class="n c${i + 1} ${arm}${x.solved === r.pairs && show(x[k]) !== show(y[k]) && x[k] < y[k] ? ' best' : ''}">${show(x[k])}</span>`;
}).join('')).join('') + '<span class="side with">With</span><span class="side without">Without</span>';
const failed = r => r.with.solved + r.without.solved < 2 * r.pairs ? `<span class="missed">Fixed with Bugfork ${r.with.solved} of ${r.pairs}, without ${r.without.solved} of ${r.pairs}</span>` : '';
const list = () => sorted.map(b => `<details name="bug" id="${b.id}" data-dir="${b.dir}"><summary class="row"><span class="what">${b.what}</span><span class="issue"><a href="${gh + b.url}">${b.name}</a>${results[b.dir] ? failed(results[b.dir]) : ''}</span>${results[b.dir] ? numbers(results[b.dir]) : '<span class="only">No result yet</span>'}</summary>${body(b)}</details>`).join('');

// The ten harder bugs: their own round, with another model and other machines, so never added up with the 20.
const pair = dir => Object.fromEntries(sides.map(([arm]) => { const r = boxd.runs.find(r => r.bug === dir && r.arm === arm && r.repeat === 1 && !r.void); return [arm, { ...r, pass: r.secondsToFirstPass, usd: r.limit ? null : r.usd }]; }));
const tens = hard.map(([dir, what, name, url]) => ({ what, name, url, r: { pairs: 1, ...pair(dir) } }));
if (!tens.every(t => t.r.with.solved && t.r.without.solved && t.r.with.pass && t.r.without.pass)) throw new Error('The text about the ten harder bugs says that both sides solved all of them');
const add = (arm, k, of = tens) => of.reduce((n, t) => n + t.r[arm][k], 0), priced = tens.filter(t => t.r.with.usd && t.r.without.usd), percent = (k, of) => Math.round((add('with', k, of) / add('without', k, of) - 1) * 100);
const whole = arm => tens.filter(t => t.r[arm].complete !== false).length, unchecked = tens.filter(t => !t.r.with.extraChecks).length;
const ahead = tens.filter(t => t.r.with.pass < t.r.without.pass).length, drop = -percent('pass');
if (drop <= 0 || percent('seconds') <= 0 || percent('usd', priced) <= 0) throw new Error('The text about the ten harder bugs no longer fits the numbers');
const tenSum = `We chose these because they are the kind Bugfork is made for: they need the data or the history of production, they are in a big app, or the project’s own first fix was not enough. Claude fixed the report in all ten on both sides. With Bugfork, the first working fix came sooner on <b>${ahead} of 10</b>, and ${drop}% sooner in total. The whole runs took ${percent('seconds')}% longer, because Claude keeps testing after that, and cost ${percent('usd', priced)}% more.`;
const tenChecks = `For ${10 - unchecked} of the ten, we also tested in secret if a fix covers everything with the same cause. ${whole('with') - unchecked} were complete with Bugfork, and ${whole('without') - unchecked} without.`;
const partly = r => sides.filter(([arm]) => r[arm].extraChecks && !r[arm].complete).map(([arm, t]) => `<span class="missed">${t}: ${r[arm].extraPassed} of ${r[arm].extraChecks} checks</span>`.replace('Without:', 'Without Bugfork:')).join('');
const tenList = tens.map(t => `<div class="row plain"><span class="what">${t.what}</span><span class="issue"><a href="${gh + t.url}">${t.name}</a>${partly(t.r)}</span>${numbers({ ...t.r, with: { ...t.r.with, solved: 1 }, without: { ...t.r.without, solved: 1 } })}</div>`).join('');

// One search, two answers. The texts are ours, and the build stops when the recorded runs say something else.
const check = (ok, what) => { if (!ok) throw new Error(`The page and the records differ: ${what}`); };
const groups = [['Node 18', t => /^Node 18/.test(t.what), 'works'], ['Node 20, 22, 24 and 26', t => /^Node 2[0246]/.test(t.what), 'same-error'], ['1 or 4 CPUs, 512 or 2048 MiB of memory', t => t.layer === 'machine', 'same-error']];
for (const [name, is, outcome] of groups) check(space.space.tried.filter(is).every(t => t.outcome === outcome) && space.fixed.filter(is).every(t => t.outcome === 'works') && space.fixed.some(is), name);
const [zone] = zones.neighbours, left = zones.fixes.upstream.neighbours[0].stillFail;
check(zone.affected.length === 17 && left.length === 8, 'time zones');
const mark = ok => `<td class="${ok ? 'yes' : 'no'}">${ok ? 'Works' : 'Fails'}</td>`;
const search = `<div class="two"><div><h3>The error goes away</h3><p>That part matters. It points at the cause.</p>
<table><caption><a href="${gh}moment/luxon/issues/1675">Luxon #1675</a>, a date in Tamil that could not be read</caption><thead><tr><th>What changed</th><th>Before the fix</th><th>With the fix</th></tr></thead><tbody>${groups.map(([name, , outcome]) => `<tr><th>${name}</th>${mark(outcome === 'works')}${mark(true)}</tr>`).join('')}</tbody></table></div>
<div><h3>The error stays</h3><p>That is where else it happens.</p>
<p class="caption"><a href="${gh}umami-software/umami/issues/4739">Umami #4739</a>, one user reported one broken time zone</p>
<p>We tried all ${zone.tested} time zones in ${Math.round(zone.ms / 1000)} s. These ${zone.affected.length} fail:</p>
<ul class="zones">${zone.affected.map((z, i) => `<li class="${left.includes(z) ? 'left' : ''}">${z.split('/').slice(1).join(' ').replaceAll('_', ' ')}${i ? '' : ' <span>reported</span>'}</li>`).join('')}</ul>
<p class="small dim">The ${left.length} in black still fail after the project’s first fix. Its <a href="${gh}umami-software/umami/pull/4748">second fix</a> was for those ${left.length}. The project did this by itself. We ran Bugfork on it later.</p></div></div>`;

const own = b => b.own.length ? `<span class="dim">The project’s own fix: ${b.own.map(([t, u]) => `<a href="${gh + u}">${t}</a>`).join(' and ')}</span>` : '';
const timeline = r => {
  const end = Math.max(r.with.end, r.without.end), at = s => `${s / end * 100}%`;
  const told = (x, k) => {
    const fork = x.steps.find(s => s.kind === 'Fork'), same = x.steps.find(s => s.kind === 'Replay' && s.text.includes('fails'));
    const parts = [fork && `VM copied at ${clock(fork.s)}`, same && `same error at ${clock(same.s)}`, x.pass != null && `first working fix at ${clock(x.pass)}`].filter(Boolean).join(', ');
    return (k === 'with' ? parts : `No VM, ${parts}`) + (x.solved ? '' : '. The final fix does not work');
  };
  return `<section class="time"><div class="timehead"><h3>${provisional ? 'Time to fix, provisional' : 'Time to fix'}</h3><button class="play">Play</button><p class="keys"><span><i></i>Until the first working fix</span><span><i class="more"></i>Until Claude was done</span><span><i class="dot"></i>Claude uses the VM</span></p></div>
<div class="race">${sides.map(([k, t]) => `<span>${t}</span><div class="track" data-k="${k}"><i class="all" style="width:${at(r[k].end)}"></i><i class="gone" style="width:${at(r[k].pass ?? 0)}"></i>${r[k].steps.filter(s => s.vm).map(s => `<u data-s="${s.s}" style="left:${at(s.s)}"></u>`).join('')}</div><time data-k="${k}">${clock(r[k].end)}</time><p class="cap" data-k="${k}">${told(r[k], k)}</p>`).join('')}</div></section>`;
};
// The same cards as on top, for this bug: every copy of the failing machine, and if it failed or worked.
const copy = (works, title, ms) => `<li><svg viewBox="0 0 64 64" aria-hidden="true"><use href="#body" fill="currentColor"/><use href="#prompt"/></svg><b>${title}</b><span class="${works ? 'good' : 'bad'}">${works ? 'Works' : 'Fails'}${ms ? ` in ${sec(ms)}` : ''}</span></li>`;
const changed = f => f.proof.variable.includes('memory') ? 'More memory' : 'One value changed';
const copies = (b, f, r) => {
  const last = r?.with.steps.findLast(s => s.kind === 'Check');
  return `<ul class="copies">${copy(false, 'Nothing changed', f?.proof?.rows[0].ms)}${f?.proof ? copy(true, changed(f), f.proof.rows[1].ms) : ''}${r ? copy(r.with.solved, 'Claude’s fix', last?.took * 1000) : copy(true, 'With a fix', b.verify)}</ul>`;
};
const body = b => `<div class="open"><div><h3>Why it fails</h3><p>${b.prodNote}</p><p class="mono">${esc(b.error)}</p><h3>The fix</h3><p>${b.fix} ${own(b)}</p></div>
<div><h3>The failing VM and its copies</h3><p class="stats">${[['Rebuild', 'rebuild'], ['Save', 'save'], ['Fork', 'fork']].map(([t, k]) => `<span>${t} <b>${sec(vms[b.dir][k] ?? b.fork)}</b></span>`).join('')}</p>${copies(b, found[b.dir], runs[b.dir])}</div>${runs[b.dir] ? timeline(runs[b.dir]) : ''}</div>`;
return { tenSum, tenChecks, tenList, finds, sum, notice, about, search, list: list() };
}
