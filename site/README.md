# Website

Plain HTML, no build step. Open `index.html` in a browser.

- `bugs.js`: the 20 bugs, from `docs/BUGS.md`, `infra/runs` and the linked issues.
- The benchmark section shows only if a `results.json` is next to `index.html`. It has the same shape as `infra/bench/results.json`. To see it: `cp infra/bench/results.json site/ && npx serve site`. Do not commit that copy.
- `.github/workflows/site.yml` puts the site on GitHub Pages, and copies the results if they exist. It runs only when you start it, and only works after Pages is turned on.
- `archivo.woff2`: [Archivo](https://github.com/Omnibus-Type/Archivo), SIL Open Font License 1.1.
