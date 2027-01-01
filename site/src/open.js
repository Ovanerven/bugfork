// The address follows the open bug, and a link to a bug opens it.
const list = document.getElementById('list');
list.querySelectorAll('details').forEach(d => d.addEventListener('toggle', () => {
  if (!d.open) return;
  if (location.hash !== '#' + d.id) history.replaceState(null, '', '#' + d.id);
  // The bug that closed above this one moves the page, so bring the row back into view.
  if (d.getBoundingClientRect().top < 0) d.scrollIntoView();
}));
const go = () => { const d = location.hash && document.getElementById(location.hash.slice(1)); if (d?.matches?.('details')) { d.open = true; d.scrollIntoView(); } };
addEventListener('hashchange', go); go();
