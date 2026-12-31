# aurral: your own profile answers 500

[aurral](https://github.com/lklynet/aurral) v3.4.1 (commit 8720773). Fix: [PR 3055](https://github.com/lklynet/aurral/pull/3055), commit a650155, in v3.5.0.

**What the user sees:** `GET /api/people/<their name>` answers 500 `{"error":"Internal server error"}`.
The pull request says the web page shows "Couldn't load <name>". This image has no web UI.

**Cause:** `TZ` is set but empty, Node then names the zone `Etc/Unknown`, and `Intl.DateTimeFormat` rejects that name.

**Where an empty TZ comes from:** aurral's own `docker-compose.yml` at v3.4.1 sets no `TZ` at all.
The pull request names `TZ=${TZ}` in a Compose file with no value set; the author hit it on Unraid.
Our production image has `TZ=""`, our development image `TZ=Etc/UTC`. Nothing else differs.

```bash
npm ci
docker build -f apps/bugs/shared/Dockerfile -t bugfork-replay .
apps/bugs/aurral/build.sh
node apps/bugs/shared/e2e.ts aurral   # Node 25: add --experimental-transform-types
```

**Real:** the aurral backend at that commit, its SQLite database, routes, sign-in and error.
**Ours:** the synthetic user `maya`; no web UI, ffmpeg or yt-dlp; the hook (`bugfork.ts`, `capture.patch`);
replay sets the seeded user's password and signs in, after finishing onboarding through the app's API.
The bundle keeps the user name (it is in the request path anyway) and four settings, `TZ` among them.
`environment.app.image` is `aurral:3.4.1-compose`, a label we chose: map it to the production image in
`BUGFORK_REPLAY_IMAGES`. The replay gets `TZ` from that image, not from the bundle.

`upstream.patch` is the part of the fix that applies to v3.4.1: the new helper and the profile page.
The fix also changes mixes and adds tests; the mixes line it changes does not exist in v3.4.1.

**Licence:** aurral is MIT. We commit build files and patches, not its source.

**Would a container be enough?** Yes for this bug: `-e TZ=` on the aurral image shows it.
What has to be right is the environment variable, set and empty, not the kernel or the machine.
