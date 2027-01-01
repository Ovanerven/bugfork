const $ = id => document.getElementById(id);
const clock = x => { const s = Math.round(x); return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`; };
const sides = [['with'], ['without']];
const start = (root, r) => {
  const q = s => root.querySelector(s), end = +q('.player').dataset.end, play = q('.play'), range = q('[type=range]');
  let t = end, frame = 0, last = 0;
  const show = () => {
    range.value = t; range.setAttribute('aria-valuetext', clock(t)); q('.clock').textContent = clock(t);
    root.querySelectorAll('[data-s]').forEach(e => e.classList.toggle('on', +e.dataset.s <= t));
    sides.forEach(([k]) => {
      const x = r[k]; q(`.track[data-k=${k}] .gone`).style.width = `${Math.min(t, x.end) / end * 100}%`;
      const now = x.steps.findLast(s => s.s <= t); q(`.now[data-k=${k}]`).textContent = t >= x.end ? (x.solved ? 'Done. The fix works' : 'Done. The fix does not work') : now ? `${now.kind}: ${now.text}` : 'Reading the prompt';
    });
  };
  const pause = () => { cancelAnimationFrame(frame); frame = 0; play.textContent = 'Play'; };
  const tick = ms => { t = Math.min(end, t + (ms - last) / 1000 * q('[name=speed]:checked').value); last = ms; show(); if (t >= end) pause(); else frame = requestAnimationFrame(tick); };
  play.onclick = () => { if (frame) return pause(); if (t >= end) t = 0; play.textContent = 'Pause'; show(); last = performance.now(); frame = requestAnimationFrame(tick); };
  range.oninput = () => { t = +range.value; last = performance.now(); show(); };
  show(); return pause;
};
$('list').querySelectorAll('details').forEach(d => {
  const stop = runs[d.dataset.dir] && start(d, runs[d.dataset.dir]);
  d.addEventListener('toggle', () => {
    if (!d.open) return stop?.();
    if (location.hash !== '#' + d.id) history.replaceState(null, '', '#' + d.id);
    // The bug that closed above this one moves the page, so bring the row back into view.
    if (d.getBoundingClientRect().top < 0) d.scrollIntoView();
  });
});
const go = () => { const d = location.hash && $(location.hash.slice(1)); if (d?.matches?.('details')) { d.open = true; d.scrollIntoView(); } };
addEventListener('hashchange', go); go();
