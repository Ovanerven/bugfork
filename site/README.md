# Website

Plain HTML. Open `index.html` in a browser, no server needed.

- `bugs.js`: the 20 bugs, from `docs/BUGS.md`, `infra/runs` and the linked issues.
- `runs.js`: the recorded sessions, made from `infra/bench/runs` with `node site/build-runs.mjs`. Do not edit it by hand.
- "What Bugfork found before Claude started" shows when `infra/bench/found.json` exists and has the bug: `{ "<folder in apps/bugs>": { "cause", "where", "differs" } }`, as plain text. Run the script again after adding it.
- `.github/workflows/site.yml` puts the site on GitHub Pages. It runs only when you start it, and only works after Pages is turned on.
- `archivo.woff2`: [Archivo](https://github.com/Omnibus-Type/Archivo), SIL Open Font License 1.1.
