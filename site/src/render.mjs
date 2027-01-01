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
const sum = `We rebuilt 20 bugs from open source projects. For ${pairs.length}, Claude Code got the same prompt twice at the same moment: once with Bugfork, once without. Open one to play both sessions back.`;
const about = [
  `These are single runs, one per bug and side, on ${day}${version}. Another run gives other times, so they do not show that one side is faster in general.`,
  `Fixed with Bugfork: ${solved('with')} of ${pairs.length}. Fixed without: ${solved('without')} of ${pairs.length}. With Bugfork took less time on ${less}, more on ${more} and the same on ${same}.`,
  `Both sides got the same complaint, error log, code and production versions, and both could use Docker. The model was claude-opus-5-6. <a href="https://github.com/Ovanerven/bugfork/blob/main/infra/bench/prompt.txt">Read the prompt</a>`,
  `The clock starts when the prompt is sent. Bugfork has already rebuilt the failure by then. It does that in the background after an error, in about 10 seconds when the image is there.${took.length ? ` The search for the line and the cause comes after that. It took ${Math.round(Math.min(...took) / 1000)} to ${Math.round(Math.max(...took) / 1000)} seconds per bug.` : ''}`,
  ...(runsHadDiagnosis ? ['Before this we ran seven pairs with an earlier version that could not find the line or the cause yet. With Bugfork took less time on 4, more on 2 and the same on 1. <a href="https://github.com/Ovanerven/bugfork/blob/main/infra/bench/results-6318583.json">See those times</a>'] : []),
  `The time ends at the final answer. Afterwards we tried every fix in a new copy of the failing machine.`,
];

const times = r => { const [a, b] = [r.with, r.without]; return [[a, b], [b, a]].map(([x, y]) => `<time${x.solved && x.seconds < y.seconds ? ' class="best"' : ''}>${clock(x.seconds)}${x.solved ? '' : ' not fixed'}</time>`).join(''); };
const list = () => sorted.map(b => `<details name="bug" id="${b.id}" data-dir="${b.dir}"><summary class="row"><span class="what">${b.what}</span><span><a href="${gh + b.url}">${b.name}</a></span>${runs[b.dir] ? times(runs[b.dir]) : '<span class="only">Reproduced</span>'}</summary>${body(b)}</details>`).join('');

const step = s => `<li data-s="${s.s}"${/Fork|Replay|Check|VM|Bugfork/.test(s.kind) ? ' class="bf"' : ''}><time>${clock(s.s)}</time><span class="kind">${s.kind}</span><span${s.code ? ` class="mono" title="${esc(s.text)}"` : ''}>${esc(s.text)}</span><time class="took">${s.took ? s.took.toFixed(1) + ' s' : ''}</time></li>`;
const player = r => {
  const end = Math.max(r.with.end, r.without.end), at = s => `${s / end * 100}%`;
  return `<section class="player" data-end="${end}"><div class="bar"><button class="play">Play</button><span><time class="clock"></time> <span class="dim">of</span> <time>${clock(end)}</time></span><fieldset aria-label="Playback speed"><span class="dim small">Speed</span>${[1, 5, 10].map(x => `<label><input type="radio" name="speed-${r.with.at}" value="${x}"${x === 10 ? ' checked' : ''}>${x}x</label>`).join('')}</fieldset></div>
<div class="tracks">${sides.map(([k, t]) => `<span class="name">${t}</span><div class="track" data-k="${k}"><i style="width:${at(r[k].end)}"></i><i class="gone"></i>${r[k].steps.map(s => `<b data-s="${s.s}" style="left:${at(s.s)}"></b>`).join('')}${r[k].pass == null ? '' : `<u data-s="${r[k].pass}" style="left:${at(r[k].pass)}"></u>`}</div><time>${clock(r[k].end)}</time><span class="now" data-k="${k}"></span>`).join('')}
<span class="name dim">Time</span><input type="range" min="0" max="${end}" step="0.1" value="${end}" aria-label="Time in the recording"></div>
<p class="small dim" style="margin-top:10px">One run per side, recorded on ${day}${version}. Each line is a step. The circle is the first moment that the code had a working fix. We found that moment afterwards.${(r.others ?? []).map(o => ` We also ran this bug another time: ${clock(o.with)} with Bugfork and ${clock(o.without)} without.${o.solved ? '' : ' Not every fix worked.'}${o.note ? ' There Bugfork could not finish its search for the cause, so Claude did not have it.' : ''}`).join('')}</p></section>
<div class="logs">${sides.map(([k, t]) => `<section><h3>${t}</h3><ol data-k="${k}">${r[k].steps.map(step).join('')}<li data-s="${r[k].end}"><time>${clock(r[k].end)}</time><span class="kind">Done</span><span>${r[k].solved ? 'The fix works' : 'The fix does not work'}</span><time></time></li></ol></section>`).join('')}</div>`;
};
const before = (f, recorded) => `<section><h3>What Bugfork finds before Claude starts</h3>
${recorded && !runsHadDiagnosis ? '<p class="small dim">This is newer than the recorded sessions below. Claude did not have it there.</p>' : ''}
<dl class="why found"><dt>Line</dt><dd class="mono">${esc(f.where)}${f.code ? `<br><span class="dim">${esc(f.code)}</span>` : ''}</dd>
${f.proof ? `<dt>Proof</dt><dd>Two copies of the same paused request. Only ${f.proof.variable.includes('memory') ? 'the memory' : `<span class="mono">${esc(f.proof.variable)}</span>`} is different.</dd>` : f.cause ? `<dt>Cause</dt><dd>${esc(f.cause)}</dd>` : `${f.differs ? `<dt>Difference</dt><dd>${esc(f.differs)}</dd>` : ''}<dt>Cause</dt><dd>Not proven</dd>`}</dl>
${f.proof ? `<ul class="proof">${f.proof.rows.map((x, i) => `<li><span>${i ? 'Changed' : 'Left alone'}</span><span class="mono">${esc(x.value)}</span><b>${i ? 'Works' : 'Fails'} with ${x.status}</b><time>${sec(x.ms)}</time></li>`).join('')}</ul>` : ''}
${f.ms ? `<p class="small dim">${f.proof ? 'The times include making the copy. ' : ''}The whole search took ${sec(f.ms)}.</p>` : ''}</section>`;
const own = b => [b.own.map(([t, u]) => `<a href="${gh + u}">${t}</a>`).join(' and '), b.ownNote].filter(Boolean).join('. ') + (b.ownNote ? '' : '.');
const body = b => `<div class="open"><dl class="why"><dt>Report</dt><dd>${b.report}</dd><dt>Works</dt><dd>${b.dev}. ${b.devNote}</dd><dt>Fails</dt><dd>${b.prod}. ${b.prodNote}</dd><dt>Error</dt><dd class="mono">${esc(b.error)}</dd><dt>A fix</dt><dd>${b.fix} <span class="dim">The project’s own fix: ${own(b)}</span></dd></dl>
${found[b.dir] ? before(found[b.dir], runs[b.dir]) : ''}${runs[b.dir] ? player(runs[b.dir]) : ''}
<div class="vm"><h3>The machine on Virtax</h3>${[['Start it', b.boot], ['Save the failing state', b.capture], ['Copy it', b.fork], ['Check a fix', b.verify]].map(([t, x]) => `<span>${t}<b>${sec(x)}</b></span>`).join('')}</div>
${b.local ? '<p class="small dim">Bugfork did not find the environment to be the cause here. We checked the working case on our own computer.</p>' : ''}</div>`;
return { finds, sum, about, list: list() };
}
