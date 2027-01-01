// Turns the data into HTML, once, when the page is built. The page needs no script to show it.
import { bugs, gh } from './bugs.mjs';

export function render({ runs, found, runsHadDiagnosis }) {
const esc = t => String(t).replace(/[&<>"']/g, c => `&#${c.charCodeAt()};`);
const clock = x => { const s = Math.round(x); return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`; };
const sec = ms => `${(Math.round(ms / 100) / 10).toFixed(1)} s`;
const names = Object.keys(runs), sides = [['with', 'With Bugfork'], ['without', 'Without']];
// Bugs with a recording first, in the order we ran them. Then the rest.
const rank = b => b.id === 'umami' ? 99 : names.includes(b.dir) ? names.indexOf(b.dir) : 50;
const sorted = [...bugs].sort((a, b) => rank(a) - rank(b));

const pairs = Object.values(runs), n = f => pairs.filter(f).length;
const less = n(r => r.with.seconds < r.without.seconds), more = n(r => r.with.seconds > r.without.seconds), same = pairs.length - less - more;
const solved = side => n(r => r[side].solved);
const day = new Date(pairs[0].with.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const version = runsHadDiagnosis ? '' : ' with an earlier version of Bugfork';
const took = Object.values(found).map(f => f.ms).filter(Boolean);
const tested = Object.values(found), lines = tested.filter(f => f.where).length, proven = tested.filter(f => f.cause).length;
const finds = `Before your agent starts, Bugfork finds the line where the error first shows up, without AI. It did that for ${lines} of ${tested.length} tested bugs. For ${proven} it also proved the cause, by changing one thing in a paused copy of the request.`;
const sum = `We rebuilt 20 bugs from open source projects. For ${pairs.length}, Claude Code got the same prompt twice at the same moment: once with Bugfork, once without. Open one to see why it failed.`;
const about = [
  `These are single runs, one per bug and side, on ${day}${version}. Another run gives other times, so they do not show that one side is faster in general.`,
  `Fixed with Bugfork: ${solved('with')} of ${pairs.length}. Fixed without: ${solved('without')} of ${pairs.length}. With Bugfork took less time on ${less}, more on ${more} and the same on ${same}.`,
  `Both sides got the same complaint, error log, code and production versions, and both could use Docker. The model was claude-opus-5-6. <a href="https://github.com/Ovanerven/bugfork/blob/main/infra/bench/prompt.txt">Read the prompt</a>`,
  `The clock starts when the prompt is sent. Bugfork has already rebuilt the failure by then. It does that in the background after an error, in about 10 seconds when the image is there.${took.length ? ` The search for the line and the cause comes after that. It took ${Math.round(Math.min(...took) / 1000)} to ${Math.round(Math.max(...took) / 1000)} seconds per bug.` : ''}`,
  ...(runsHadDiagnosis ? ['Before this we ran seven pairs with an earlier version that could not find the line or the cause yet. With Bugfork took less time on 4, more on 2 and the same on 1. <a href="https://github.com/Ovanerven/bugfork/blob/main/infra/bench/results-6318583.json">See those times</a>'] : []),
  ...Object.entries(runs).flatMap(([dir, r]) => (r.others ?? []).map(o => `We ran ${bugs.find(b => b.dir === dir).name} another time: ${clock(o.with)} with Bugfork and ${clock(o.without)} without.${o.solved ? '' : ' Not every fix worked.'}${o.note ? ' There Bugfork could not finish its search for the cause, so Claude did not have it.' : ''}`)),
  `For ${bugs.filter(b => b.local).map(b => b.name).join(' and ')}, Bugfork did not find the environment to be the cause. We checked the working case on our own computer.`,
  `The time ends at the final answer. Afterwards we tried every fix in a new copy of the failing machine.`,
];

const times = r => { const [a, b] = [r.with, r.without]; return [[a, b], [b, a]].map(([x, y]) => `<time${x.solved && x.seconds < y.seconds ? ' class="best"' : ''}>${clock(x.seconds)}${x.solved ? '' : ' not fixed'}</time>`).join(''); };
const list = () => sorted.map(b => `<details name="bug" id="${b.id}" data-dir="${b.dir}"><summary class="row"><span class="what">${b.what}</span><span><a href="${gh + b.url}">${b.name}</a></span>${runs[b.dir] ? times(runs[b.dir]) : '<span class="only">Reproduced</span>'}</summary>${body(b)}</details>`).join('');

const own = b => b.own.length ? `<span class="dim">The project’s own fix: ${b.own.map(([t, u]) => `<a href="${gh + u}">${t}</a>`).join(' and ')}</span>` : '';
const bars = r => `<div class="bars">${sides.map(([k, t]) => `<span>${t}</span><i style="width:${r[k].seconds / Math.max(r.with.seconds, r.without.seconds) * 100}%"></i><time>${clock(r[k].seconds)}</time>`).join('')}</div>`;
// The same cards as on top, for this bug: every copy of the failing machine, and if it failed or worked.
const copy = (works, title) => `<li><svg viewBox="0 0 64 64" aria-hidden="true"><use href="#body" fill="currentColor"/><use href="#prompt"/></svg><b>${title}</b><span class="${works ? 'good' : 'bad'}">${works ? 'Works' : 'Fails'}</span></li>`;
const changed = f => f.proof.variable.includes('memory') ? 'More memory' : 'One value changed';
const copies = (b, f, r) => `<ul class="copies">${copy(false, 'Nothing changed')}${f?.proof ? copy(true, changed(f)) : ''}${copy(r ? r.with.solved : true, r ? 'Claude’s fix' : 'With a fix')}</ul>`;
const body = b => `<div class="open"><div><h3>Why it fails</h3><p>${b.prodNote}</p><p class="mono">${esc(b.error)}</p><h3>The fix</h3><p>${b.fix} ${own(b)}</p></div>
<div>${runs[b.dir] ? `<h3>Time to fix</h3>${bars(runs[b.dir])}` : ''}<h3>Copies of the failing VM</h3>${copies(b, found[b.dir], runs[b.dir])}</div></div>`;
return { finds, sum, about, list: list() };
}
