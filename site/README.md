# Website

`index.html` is the whole website in one file, with no server and no other files needed. It is made from `src`, so do not edit it by hand:

```sh
node site/build.mjs 1 --diagnosis
```

- `src/page.html`, `src/style.css`, `src/open.js`: the page, its look, and links to one bug.
- `src/render.mjs`: turns the data into HTML while building. The page shows everything without a script.
- `src/bugs.mjs`: the 20 bugs, from `docs/BUGS.md`, `infra/runs` and the linked issues.
- Times come from `infra/bench/runs`. What Bugfork finds before an agent starts comes from `infra/bench/found.json` and `infra/trace/results`.
- New benchmark runs: put them in `infra/bench/runs` and build again. `1` is the first repeat to show. A pair with a `note` makes way for the next one and stays on the page as times. `--diagnosis` says that Claude already got what Bugfork found.
- `.github/workflows/site.yml` puts the site on GitHub Pages. It runs only when you start it, and only works after Pages is turned on.
