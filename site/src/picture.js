// The clocks in the story on top. They follow the CSS animation, which plays these steps at the speed of the recorded run.
{
  const story = document.querySelector('.story'), again = story.querySelector('.again');
  const [start, save, copy, work] = ['start', 'save', 'copy', 'work'].map(k => +story.dataset[k]);
  const START = 2700, SAVE = 5800, COPY = 7100, s = ms => (ms / 1000).toFixed(1) + ' s'; // the same moments as in style.css
  const clocks = [...story.querySelectorAll('.clock')].map(e => [e, e.textContent, COPY + +(e.dataset.end ?? work)]);
  const vm = t => t < START + start ? `Starting ${s(Math.max(0, t - START))}` : t < SAVE ? `Started in ${s(start)}` : t < SAVE + save ? `Saving ${s(t - SAVE)}`
    : t < COPY ? `Saved in ${s(save)}` : t < COPY + copy ? `Copying ${s(t - COPY)}` : `Copied in ${s(copy)}`;
  const moves = () => story.getAnimations({ subtree: true });
  const tick = () => {
    // An animation that is done stands still, so the last one tells the time.
    const t = Math.max(...moves().map(a => a.currentTime));
    for (const [e, text, end] of clocks) {
      e.classList.toggle('runs', t < end);
      e.textContent = t >= end ? text : 'vm' in e.dataset ? vm(t) : s(Math.max(0, t - COPY));
    }
    if (clocks.some(([, , end]) => t < end)) requestAnimationFrame(tick);
  };
  again.onclick = () => { for (const a of moves()) { a.currentTime = 0; a.play(); } requestAnimationFrame(tick); };
  if (moves().length) tick(); else again.hidden = true;
}
