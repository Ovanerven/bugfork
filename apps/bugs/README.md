# Real bugs

Open-source bugs that need a certain production environment. Status and numbers: [docs/BUGS.md](../../docs/BUGS.md).

Each folder adds one app to Bugfork:

| File | What it is |
| --- | --- |
| `Dockerfile` | The app at the buggy version, in `/app` as a git repository with one commit. Build arguments select the environment. |
| `bug.mjs` | How to start the app (`app: { command, port, ready, env }`), how to `seed` it, and optionally `before`, `after` and `headers` |
| `trigger.mjs` | Makes the request fail against a base URL, as a user would |
| `bug.json` | The production and the development image, the image name a bundle records for each, and the status of the failure |
| `upstream.patch` | The project's own fix, to compare with. Never in the image. |

A bug whose failure cannot happen in a local container sets `"needsVm": true` in `bug.json` and adds `local-bundle.json`,
made by hand. The local check then only shows that the request and the replay path work.

Small services around one library or Node bug have only `app/`, `bug.json`, `trigger.mjs` and `fix.patch`. `bug.json` holds the issue,
the cause, and the Node version and settings of both environments. Build one with `node apps/bugs/shared/build.mjs <name>`.
The library and the versions are real; the service and `fix.patch` are ours.
With `"history": true` the environment is the same, and the control leaves out the earlier requests.

`shared/` holds the rest: the process supervisor with the replay contract, `capsule-restart`, the SDK bundled as one file, and the local check.

```bash
npm ci
docker build -f apps/bugs/shared/Dockerfile -t bugfork-replay .
apps/bugs/<name>/build.sh
npx tsx apps/bugs/shared/e2e.ts <name>
```

We commit build scripts and patches, not upstream source. Each project keeps its own licence.
