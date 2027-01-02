# Website

`index.html` is the whole website in one file, with no server and no other files needed. It is made from `src`, so do not edit it by hand:

```sh
node site/build.mjs
```

- `src/page.html`, `src/style.css`, `src/picture.js`, `src/play.js`, `src/open.js`: the page, its look, the playback of the two runs, and links to one bug.
- `src/render.mjs`: turns the data into HTML while building. The page shows everything without a script, except the playback.
- `src/bugs.mjs`: the 20 bugs, from `docs/BUGS.md`, `infra/runs` and the linked issues.
- The steps of a session come from `infra/bench/runs`. "One search, two answers" comes from `infra/trace/space` and `infra/trace/neighbours`. What Bugfork finds before an agent starts comes from `infra/bench/found.json` and `infra/trace/results`.
- New benchmark results: `node infra/bench/bench.mjs results` writes `infra/bench/results.json`, then build again. The page takes the middle value per bug and says which bugs have no result yet. Without that file, or with runs of an older version, the page calls the numbers provisional.
- `.github/workflows/site.yml` puts the site on GitHub Pages. It runs only when you start it, and only works after Pages is turned on.
