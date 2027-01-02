// Play draws both bars again, ten times as fast as it happened.
const clock = x => { const s = Math.round(x); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
for (const [dir, r] of Object.entries(runs)) {
  const root = document.querySelector(`[data-dir="${dir}"]`), q = s => root.querySelector(s), play = q('.play');
  const end = Math.max(r.with.end, r.without.end), rest = {};
  for (const k in r) rest[k] = q(`.cap[data-k=${k}]`).textContent;
  let t = end, frame = 0, last = 0;
  const show = () => {
    root.querySelectorAll('[data-s]').forEach(e => e.classList.toggle('later', +e.dataset.s > t));
    for (const k in r) {
      const x = r[k], w = s => `${Math.min(t, s) / end * 100}%`, now = x.steps.findLast(([s]) => s <= t);
      q(`.track[data-k=${k}] .all`).style.width = w(x.end); q(`.track[data-k=${k}] .gone`).style.width = w(x.pass ?? 0);
      q(`time[data-k=${k}]`).textContent = clock(Math.min(t, x.end));
      q(`.cap[data-k=${k}]`).textContent = t >= x.end ? rest[k] : now ? now[1] : 'Reads the prompt';
    }
  };
  const stop = () => { cancelAnimationFrame(frame); frame = 0; play.textContent = 'Play'; };
  const tick = ms => { t = Math.min(end, t + Math.max(0, ms - last) / 100); last = ms; show(); if (t >= end) stop(); else frame = requestAnimationFrame(tick); };
  play.onclick = () => { if (frame) return stop(); if (t >= end) t = 0; play.textContent = 'Pause'; show(); last = performance.now(); frame = requestAnimationFrame(tick); };
  root.addEventListener('toggle', () => { if (!root.open) stop(); });
}
