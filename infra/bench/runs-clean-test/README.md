# Does Bugfork's own code in the developer image help a plain agent?

Written before the runs. In every earlier plain run Claude opened something of Bugfork in `app:dev` or the repository.
Nobody knows if that makes it faster or slower, so this test has no expected direction.

- **original:** `app:dev` and the repository as in all runs until now.
- **cleaned:** the copy from `infra/bench/clean`, without Bugfork's code. Its working folder also has no "bugfork" in its path.

Both sides are plain Claude Code without Bugfork: same prompt, rules, model, effort and sandbox. Bugs: rsshub, aurral and payload,
with 3 runs of each kind. Each time one original and one cleaned run go side by side, and they swap Docker and ports every round.

**Compared:** seconds until Claude finishes, seconds until the first state of the folder that the judge accepts, tokens, price, and solved or not.
The judge is the usual one on the Bugfork host and comes later. A patch for a cleaned app is first merged into production's own
repository, which has the recording hook in the same files.

A run counts unless Claude Code itself was cut off. Then the pair is kept as `void-*` and runs again. Every run is in this folder.
With three runs each, only a large difference that shows in every round says something.

## The cleaned copies, checked before the runs

- No file, path, setting, image history or commit names Bugfork. RSSHub's own Steam pages and Hono's types use the word "capsule"; that is theirs.
- The same requests give the same answers. RSSHub's feed comes from the real website: the original reads a small stand-in page of ours.
- Production's error is the same: aurral with an empty `TZ`; payload on `postgres:17.12-bookworm`, with the same stack trace;
  rsshub with a limit on the address space (`ulimit -v`). That limit has to be 46 to 50 GB for the original, and 30 to 42 GB for the copy,
  because Bugfork's hook makes the original load one more WebAssembly module.
- The prompt is exactly the same for both.

## What went wrong

- During round 1 we saw that our sandbox made Claude Code's Write and Edit tools refuse to work in the cleaned side's new folder.
  rsshub round 1 had finished. Its cleaned run had never tried those tools and had no refused call, so it counts.
  aurral round 1 was stopped halfway without a result and started again after the repair (`deny file-read-data` instead of all reads).
