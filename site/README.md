# Website

Plain HTML. Open `index.html` in a browser, no server needed.

- `bugs.js`: the 20 bugs, from `docs/BUGS.md`, `infra/runs` and the linked issues.
- `runs.js`: made by `node site/build-runs.mjs`, from the repo root. Do not edit it by hand. It holds:
  - the recorded sessions, from `infra/bench/runs`
  - what Bugfork finds before an agent starts, from `infra/bench/found.json` and `infra/trace/results`
- New benchmark runs: put them in `infra/bench/runs` and run `node site/build-runs.mjs 1 --diagnosis`. `1` is the first repeat to show. A pair with a `note` makes way for the next one and stays on the page as times. `--diagnosis` says that Claude already got what Bugfork found in those runs. Leave it out for older runs, and the page says that Claude did not have it. All counts, dates and times on the page follow from the files.
- `.github/workflows/site.yml` puts the site on GitHub Pages. It runs only when you start it, and only works after Pages is turned on.
- `archivo.woff2`: [Archivo](https://github.com/Omnibus-Type/Archivo), SIL Open Font License 1.1.
