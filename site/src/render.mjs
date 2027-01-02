// Turns the data into HTML, once, when the page is built. The page needs no script to show it.
import { bugs, gh } from './bugs.mjs';
import { hard } from './hard.mjs';

export function render({ results, runs, found, vms, provisional, searches, days, space, zones, order, boxd, hardRuns }) {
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
const list = () => every.map(({ b, r, what, name, url }) => b
  ? `<details name="bug" id="${b.id}" data-dir="${b.dir}"><summary class="row"><span class="what">${b.what}</span><span class="issue"><a href="${gh + b.url}">${b.name}</a>${failed(r)}</span>${numbers(r)}</summary>${body(b)}</details>`
  : `<div class="row plain"><span class="what">${what}</span><span class="issue"><a href="${gh + url}">${name}</a></span>${numbers(r)}</div>`).join('');

// The harder bugs join the 20 in one list. The times of each group stay visible under it.
const pair = (dir, runs) => Object.fromEntries(sides.map(([arm]) => { const r = runs.find(r => r.bug === dir && r.arm === arm && !r.void); return [arm, { ...r, pass: r.secondsToFirstPass, usd: r.limit ? null : r.usd, solved: r.solved ? 1 : 0 }]; }));
const more14 = hard.map(([dir, what, name, url]) => { const sonnet = !hardRuns.some(r => r.bug === dir); return { dir, what, name, url, sonnet, r: { pairs: 1, ...pair(dir, sonnet ? boxd.runs : hardRuns) } }; });
const every = [...bugs.filter(b => results[b.dir]).map(b => ({ dir: b.dir, b, r: results[b.dir] })), ...more14], gain = t => t.r.with.pass / t.r.without.pass;
if (every.length !== 34 || !every.every(t => t.r.with.solved && t.r.without.solved && t.r.with.pass && t.r.without.pass)) throw new Error('The text says that both sides solved all 34 bugs');
every.sort((a, b) => gain(a) - gain(b));
const add = (arm, k, of) => of.reduce((n, t) => n + t.r[arm][k], 0), change = (k, of) => Math.round((add('with', k, of) / add('without', k, of) - 1) * 100), priced = every.filter(t => t.r.with.usd && t.r.without.usd);
const groups34 = [['The first 20', every.filter(t => t.b)], ['4 harder ones', every.filter(t => !t.b && !t.sonnet)], ['10 harder ones, with Claude Sonnet 5.6', every.filter(t => t.sonnet)], ['All 34', every]];
const said = (k, of, less, more) => { const x = change(k, of); return `${Math.abs(x)}% ${x < 0 ? less : more}`; };
const ahead = every.filter(t => t.r.with.pass < t.r.without.pass).length;
const sum34 = `Claude Code gets the same prompt twice, once with Bugfork and once without, and it fixed every bug both times. Over 34 real bugs, Claude had a working fix <b>${said('pass', every, 'sooner', 'later')}</b> with Bugfork, and the full runs were <b>${said('seconds', every, 'shorter', 'longer')}</b>.`;
const full = x => x < 3600 ? clock(x) : `${Math.floor(x / 3600)}:${clock(x % 3600).padStart(5, '0')}`;
const sums = [['pass', full, every], ['seconds', full, every], ['usd', usd, priced]].map(([k, show, of], i) => sides.map(([arm], j) => { const x = add(arm, k, of); return `<span class="n c${i + 1} ${arm}${x < add(sides[1 - j][0], k, of) ? ' best' : ''}">${show(x)}</span>`; }).join('')).join('');
const total34 = `<div class="row plain all"><span class="what">All 34 bugs</span><span class="issue"></span>${sums}<span class="side with">With</span><span class="side without">Without</span></div>`;
const whole = arm => more14.filter(t => t.r[arm].extraChecks && t.r[arm].complete).length, checked = more14.filter(t => t.r.with.extraChecks).length;
const checks34 = `For ${checked} of the harder bugs, we also tested in secret if the fix covers everything with the same cause. ${whole('with')} did with Bugfork, and ${whole('without')} without.`;
const byGroup = `<table class="groups"><thead><tr><th></th><th>First working fix</th><th>Full run</th><th>Cost</th></tr></thead><tbody>${groups34.map(([name, of]) => `<tr><th>${name}</th><td>${said('pass', of, 'sooner', 'later')}</td><td>${said('seconds', of, 'shorter', 'longer')}</td><td>${said('usd', of.filter(t => priced.includes(t)), 'less', 'more')}</td></tr>`).join('')}</tbody></table>`;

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
return { total34, sum34, checks34, byGroup, finds, notice, about, search, list: list() };
}
