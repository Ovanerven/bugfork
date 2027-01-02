# Cleaned developer images

The images in `apps/bugs` hold Bugfork's own code: the recording hook, a supervisor, and the parts that replay a failure.
A plain agent can read and use those. These files make a copy of each developer image without them:
the same app, the same package versions, the same base image, ready on port 8080.

    infra/bench/clean/build.sh <bug>...     makes clean-<bug>:dev from the bug's own development image
    infra/bench/clean/check.sh <bug>...     looks for leftovers, and compares requests with the original

Removed: `/opt/capsule`, `/captures`, `capsule-restart`, the hook files and calls in the app, `CAPSULE_*`, `APP_IMAGE`
and `DB_IMAGE`, stand-ins for web pages, rows and sign-ins for a replay, and Bugfork in commit messages.
Kept: everything of the app itself. The small services keep a plain web server in `/opt/web/serve.mjs`.
The app runs directly, so its log is in `docker logs`.

## Checks

- `hooks.test.mjs`: [hooks.mjs](hooks.mjs) lists every place where Bugfork's code sat. The list cleans an app, and it gives production's files back exactly.
- `translate.test.mjs`: every known fix becomes a patch for the cleaned app and comes back as the same change. The harness uses this to judge a fix in production's own repository, and for patches that go to or come from a Bugfork fork.
- `compare.mjs`: for all 19 bugs except Umami, the bug's own request gives the same answer in the original and the cleaned copy, and the cleaned copy still fails in production's conditions. `rsshub/check-memory.sh` does the second part for rsshub, where the cause is the machine's memory.
- Umami needs rows first, so we checked it by hand: 200 on PostgreSQL's Debian 12 image, and production's error on the Debian 13 image. Its build contained Bugfork's code, so we built it again from the cleaned sources.
- `bench.mjs fresh`: refuses an image or repository with Bugfork in it. We tried that with an original image.

`logs/` holds the production log of the 11 bugs where the old log named a file of ours or a file of the old build.
