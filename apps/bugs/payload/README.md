# Payload: drag and drop returns 500 on one Postgres image

Upstream fix: https://github.com/payloadcms/payload/pull/14867 (released in 3.73.0).

**The user sees:** on a task board, moving a card returns "Something went wrong" (500). The same
steps work on `postgres:17.12-alpine`, and fail on `postgres:17.12-bookworm`.

**Cause:** Payload's order keys are case sensitive (`Zz` comes before `a0`), and a database that
sorts text by language (glibc `en_US.utf8`) puts `Zz` after `a1`. Alpine compares bytes.

**Run it** (from the repo root, after `npm ci`):

    docker build -f apps/bugs/shared/Dockerfile -t bugfork-replay .
    apps/bugs/payload/build.sh
    npx tsx apps/bugs/shared/e2e.ts payload

**Two patches.** `upstream.patch` changes how new keys are written. Rows written before it keep
their `Zz`, so the replay still fails and new cards can get a duplicate key. `fix.patch` is ours:
the adapter compares order keys with `COLLATE "C"`, so old rows work too. It does not remove
duplicates already stored, and the existing index does not serve these comparisons.
Upstream knows this: a comment in its fix says old keys may sort wrongly, and to consider a migration.
Also checked: Payload 3.97.0 on bookworm with rows `a0, a1, Zz` still returns 500 on the move.

**State:** the task rows (`id`, `_order`) at the failure. Titles are dropped by redaction. The trail
is left empty on purpose: the rows already hold the earlier moves, so replaying them would apply
them twice.

**Ours, not Payload's:** the board server, `POST /api/tasks/:id/move` (it calls Payload's reorder
endpoint), the `afterError` hook and the image. Payload's own reorder body uses `newKeyWillBe` and
`target.key`; default redaction drops any field containing "key", so that body would not replay.

**Licence:** Payload is MIT. We commit patches and build scripts, not its source.

**Would a container be enough?** Yes. The cause is in the database image, and the same image
reproduces it in Docker on a laptop, if you know which image production runs.
