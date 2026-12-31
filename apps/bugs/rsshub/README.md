# RSSHub: a feed fails on a machine with less than about 6 GiB of RAM

Issues: https://github.com/DIYgod/RSSHub/issues/23332, /23529, https://github.com/oxc-project/oxc/issues/11834
Fix: https://github.com/oxc-project/oxc/pull/30892 (oxc-parser 0.163.0). App-side fallback: https://github.com/DIYgod/RSSHub/pull/23345 (closed).

Seen by the user: `GET /hotukdeals/hottest` answers 503 `RangeError: Array buffer allocation failed`. The server stays up.
Cause: oxc-parser 0.150.0 raw transfer reserves one 6 GiB ArrayBuffer, which Linux can refuse on a small machine.

`upstream.patch` is RSSHub PR 23345, not the real fix: that one is in Rust in oxc-parser and cannot be installed offline.

## Run

    npm ci
    docker build -f apps/bugs/shared/Dockerfile -t bugfork-replay .
    apps/bugs/rsshub/build.sh
    npx tsx apps/bugs/shared/e2e.ts rsshub

The local check does not show the failure. Docker on the test Mac runs with `vm.overcommit_memory=1`.
It checks that the request and a hand-made bundle (`local-bundle.json`) work. The failure needs a 2 GiB VM.
On Virtax it fails with 2 GiB and works with 8 GiB, from the same image: see [docs/BUGS.md](../../../docs/BUGS.md).

## Real and ours

Real: RSSHub at f99e982c with its route, parser call and oxc-parser 0.150.0, run from source with tsx (upstream ships a bundle).
Ours: `bugfork.ts` and `integration.patch`, which record the web page the route reads and serve it again in replay mode.
Ours: the web page. It is synthetic, served by `bug.mjs` outside replay mode. Nothing calls hotukdeals.com.
RSSHub is AGPL-3.0; its source is downloaded during the build, not committed here.

Would a container be enough? No: a container limited to 768 MB on a 16 GB Linux host (`vm.overcommit_memory=0`) answered 200.
The machine's RAM and the kernel's overcommit setting do.
