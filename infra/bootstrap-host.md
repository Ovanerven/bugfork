# Bootstrap a boxd host for Bugfork

One boxd machine runs Virtax (control, worker, ingress), the app image registry and the Bugfork
service. Commands marked **laptop** run on your computer, **host** on the boxd machine.

See the [measured boxd run](killtest/RESULTS.md). Check the prerequisites in step 2 before installing.
The host examples assume this repo is checked out at `~/bugfork`. Substitute your own host IP,
network interface and repository URL wherever you see angle brackets.

## 1. Create the host (laptop)

```bash
boxd machine new bugfork-host --vcpu 4 --memory 16G --auto-suspend-timeout=0 --auto-hibernate-timeout=0
ssh bugfork-host.boxd true        # the boxd CLI keeps this alias in ~/.ssh/config
```

For the first test add `--auto-destroy-timeout=14400` (destroyed 4 h after it starts, for good).
The machine costs money while it runs: `boxd manage usage`, and `boxd machine pause bugfork-host`
between sessions (a paused host runs nothing, the Bugfork service included).

## 2. Kill test (host, `ssh bugfork-host.boxd`)

```bash
ls -l /dev/kvm                         # must exist (nested virtualization)
uname -r                               # must be 6.17 or later
sudo -n true && echo sudo-ok           # passwordless sudo
. /etc/os-release && echo $PRETTY_NAME # Ubuntu 24.04+ or Debian 13
ip -4 addr; ip route show default      # note <HOST_IP> and <HOST_NIC> for cluster.toml
df -h /var/lib                         # 40 GiB pool + 20 GiB free at least

sudo apt-get update
sudo apt-get install -y "linux-headers-$(uname -r)"   # the host module is built with DKMS against these
```

- Kernel older than 6.17 on Ubuntu 24.04: `sudo apt-get install -y linux-generic-hwe-24.04 && sudo reboot`,
  then check `uname -r` again. **A boxd machine may boot a kernel boxd supplies, so that a kernel
  installed inside has no effect.** If `uname -r` does not change, or there are no headers for the
  running kernel in apt, Virtax cannot be installed here.
- No `/dev/kvm`: stop.

## 3. Install the cluster (laptop)

`virtax-install` configures the host over SSH from your computer.

```bash
mkdir -p ~/bugfork-cluster && cd ~/bugfork-cluster
curl -fsSL https://storage.googleapis.com/virtax-releases/install-virtax-install.sh | sh
cp /path/to/bugfork/infra/cluster.toml.example cluster.toml     # fill in the placeholders
./virtax-install up cluster.toml --dry-run
./virtax-install up cluster.toml
```

`up` can be run again at any time. boxd machines have Docker installed, whose firewall drops
forwarded traffic; the installer looks at the host's firewall and prints what to allow. Do what it
says and run `up` again.

The end of the output names the control API and `.virtax-state/api-key`. Keep that directory private.

## 4. vx on the host

```bash
# laptop: hand the host the operator key without putting it in a command line
ssh bugfork-host.boxd 'install -m 600 /dev/null ~/.virtax-api-key && cat > ~/.virtax-api-key' < ~/bugfork-cluster/.virtax-state/api-key

# host
curl -fsSL https://storage.googleapis.com/virtax-releases/install-vx.sh | sh
export PATH="$HOME/.local/bin:$PATH"
export VIRTAX_API=<HOST_IP>                       # no port: the SDK and vx use 7400
export VIRTAX_API_KEY="$(cat ~/.virtax-api-key)"
vx node list                                      # ctl-0, worker-0, ingress-0
```

The control API on 7400 is not TLS here. Never publish that port (no `boxd machine proxy` for it).

## 5. The app image (host)

The cluster has to pull the app image from a registry. Either push it to a public registry
(`ghcr.io/<owner>/ledgerly`) and skip to the build, or run one on the host:

```bash
docker run -d --name registry --restart=always \
  -p 127.0.0.1:5000:5000 -p <HOST_IP>:5000:5000 -v registry:/var/lib/registry registry:2

# The cluster fetches from a private address only when it keeps a sign-in for that registry
# (the registry itself asks for none). Loopback is never fetched from.
echo unused | vx registry-credential create <HOST_IP>:5000 --username capsule --password-stdin
```

Build and push. Docker pushes to `localhost` over HTTP without configuration; the cluster pulls the
same repository as `<HOST_IP>:5000`, over HTTP because it is a private (RFC 1918) address. If
`<HOST_IP>` is not one, use a public registry instead.

```bash
git clone <repo-url> ~/bugfork && cd ~/bugfork
# The commit production runs. The tag and APP_COMMIT must equal bundle.app.commit, character for character.
COMMIT=$(git rev-parse HEAD)
docker build -f apps/ledgerly/Dockerfile --build-arg APP_COMMIT=$COMMIT -t localhost:5000/ledgerly:$COMMIT .
docker push localhost:5000/ledgerly:$COMMIT
```

For **Umami #4739**, use this build instead of the Ledgerly commands. Start in the repo root on the host.
The two tags refer to the same build so capture and replay fingerprints are comparable.

```bash
cd ~/bugfork
npm ci
apps/umami-capsule/scripts/prepare.sh
COMMIT=$(git -C apps/umami-capsule/upstream rev-parse HEAD)
docker build -f apps/umami-capsule/Dockerfile -t capsule-umami:3.4.1 -t localhost:5000/capsule-umami:$COMMIT .
docker push localhost:5000/capsule-umami:$COMMIT
```

What the image must do (the service depends on it):

- start Postgres and the app from its own command, listening on port 8080;
- have `node` on `PATH` (the service talks to the app by running a small node program in the machine);
- keep the source in `/app` as a git repository with `git` installed (`capsule_diff` is `git diff`);
- with `CAPSULE_MODE=replay`: serve `/__capsule/health` and `/__capsule/seed`, require
  `x-capsule-token` = `$CAPSULE_TOKEN`, use `$CAPSULE_CLOCK` as the time, and set
  `x-capsule-fingerprint` on 5xx.

## 6. The Bugfork service (host)

```bash
cd ~/bugfork && npm ci        # Node 22.12 or later
install -m 600 /dev/null ~/bugfork.env
cat > ~/bugfork.env <<ENV
VIRTAX_API=<HOST_IP>
VIRTAX_API_KEY=$(cat ~/.virtax-api-key)
BUGFORK_APP_IMAGE=<HOST_IP>:5000/ledgerly
BUGFORK_INGEST_SECRET=$(openssl rand -hex 32)
BUGFORK_TOKEN=$(openssl rand -hex 32)
BUGFORK_HOST=127.0.0.1
BUGFORK_DATA_DIR=$HOME/bugfork-data
BUGFORK_CONSOLE_ORIGIN=http://localhost:5173
ENV
```

For Umami, replace the image line in `~/bugfork.env` with these settings before starting the service. Bundles that
record a Postgres image need the image map: without an entry for it, nothing boots.

```ini
BUGFORK_REPLAY_IMAGES={"postgres:17.12-trixie":"<HOST_IP>:5000/capsule-umami"}
BUGFORK_DEV_IMAGE=<HOST_IP>:5000/capsule-umami:<commit>-bookworm
BUGFORK_RESTART_CMD=capsule-restart
BUGFORK_HEALTH_TIMEOUT_SEC=180
BUGFORK_PREWARM_COMMITS=559e3c607c23d2c72d9bd4f6481bda428255323c
```

- In a file that a shell also reads (`. ~/bugfork.env`), put the JSON in single quotes.
- `BUGFORK_DEV_IMAGE` is the developer's environment for the control run. Build it with
  `--build-arg DB_BASE=postgres:17.12-bookworm` and push it as `localhost:5000/capsule-umami:<commit>-bookworm`.
- The service keeps one unused disk of every configured image, so that the next import is short.
- Every setting for matching, controls, bursts and the webhook: [packages/service/README.md](../packages/service/README.md).

| Variable | Default | |
|---|---|---|
| `BUGFORK_REPLAY_IMAGES` | none | JSON from a recorded image to the replay image that stands for it |
| `BUGFORK_DEV_IMAGE` | none | the developer's environment, for the control run |
| `BUGFORK_APP_IMAGE` | none | used when no recorded image chooses one; without a tag, `:<bundle.app.commit>` is added |
| `BUGFORK_INGEST_SECRET` | none | the same value the SDK signs with |
| `BUGFORK_TOKEN` | none | bearer token for the API; `serve` will not start without it |
| `BUGFORK_HOST` / `BUGFORK_PORT` | `127.0.0.1` / `8787` | |
| `BUGFORK_CONSOLE_ORIGIN` | `http://localhost:5173` | comma-separated CORS origins |
| `BUGFORK_DATA_DIR` | `./.bugfork-data` | set it, so that the CLI and the service see the same data |
| `BUGFORK_TTL_DAYS` | `7` | |
| `BUGFORK_APP_PORT` | `8080` | |
| `BUGFORK_CPUS` / `BUGFORK_MEMORY_GIB` | `2` / `2` | per machine, when the bundle does not record production's size |
| `BUGFORK_SOURCE_AFTER_CAPTURE` | `remove` | `remove`, `stop` or `keep` |
| `BUGFORK_HEALTH_TIMEOUT_SEC` | `60` | |
| `BUGFORK_SWEEP_SEC` | `60` | TTL sweep interval |
| `BUGFORK_RESTART_CMD` | `ledgerly-restart` | run in a fork by verify, to load the code on disk |
| `BUGFORK_PREWARM_COMMITS` | none | comma-separated commits whose app image `serve` imports at start, so the first capsule after a host restart skips the cold image import (72 s cold vs 44 ms warm, measured) |
| `BUGFORK_REGISTRY_CREDENTIAL` | none | id of a saved credential, for a private remote registry |

Run it under systemd:

```bash
sudo tee /etc/systemd/system/bugfork.service >/dev/null <<UNIT
[Unit]
Description=Bugfork service
After=network-online.target

[Service]
User=$USER
WorkingDirectory=$HOME/bugfork/packages/service
EnvironmentFile=$HOME/bugfork.env
ExecStart=$(command -v node) bin/bugfork.js serve
Restart=on-failure

[Install]
WantedBy=multi-user.target
UNIT
sudo systemctl daemon-reload && sudo systemctl enable --now bugfork
journalctl -u bugfork -f
```

Or in tmux: `tmux new -s bugfork 'set -a; . ~/bugfork.env; node ~/bugfork/packages/service/bin/bugfork.js serve'`.

The CLI needs the same environment; a shell function gives it:

```bash
bugfork() ( set -a; . ~/bugfork.env; exec node ~/bugfork/packages/service/bin/bugfork.js "$@" )
```

## 7. Connect privately (laptop)

```bash
ssh -N -L 8787:127.0.0.1:8787 bugfork-host.boxd
```

In another terminal, use `export BUGFORK_API=http://127.0.0.1:8787` and supply the matching
`BUGFORK_TOKEN` through your environment. The SDK endpoint on the laptop is
`http://127.0.0.1:8787/api/ingest`. Keep both service and control ports private.

For the synthetic Umami stacks on the **host**, use the signed file path below to keep the service on
loopback. The app writes a capture to disk and the CLI ingests it into the service's data directory.
The running console follows the same records. The Compose app receives only its own capture settings.

```bash
cd ~/bugfork
(
  . ~/bugfork.env
  export BUGFORK_INGEST_SECRET
  export BUGFORK_HMAC_KEY="$(openssl rand -hex 32)"
  unset BUGFORK_ENDPOINT
  apps/umami-capsule/scripts/seed-demo.sh
)
apps/umami-capsule/scripts/trigger.sh prod
bugfork reproduce "$(ls -t apps/umami-capsule/.local/prod/cap_*.json | head -1)"
apps/umami-capsule/scripts/trigger.sh dev
```

## 8. First real run: check these

1. `bugfork reproduce <bundle.json>` ends in `SAME ERROR REPRODUCED`.
2. `bugfork fork <id>`, then over the API `exec` `["curl","-m","5","https://example.com"]` fails (egress off).
3. A second fork and a `bugfork reset` work while the first fork runs (disks are copied).
   `POST /api/forks/<machineId>/verify` answers `passed: false, reproduced: true` on an unpatched
   fork, and `passed: true` once the fix is applied.
4. The app's in-memory state survives: a replay in a fork returns the same fingerprint.
5. `vx machine list`, `vx disk list`, `vx point list`, `vx network list` after `bugfork purge`: nothing of the capsule is
   left. One disk per configured image stays on purpose.

`live-check.ts` does most of this by itself and also checks isolation, sizes and timings. `image-check.ts` checks the
kept images, and `live-bug.ts` takes one bug from [apps/bugs](../apps/bugs/README.md) through the whole flow:

```bash
set -a; . ~/bugfork.env; set +a
npx tsx infra/live-check.ts <bundle.json>
BUGFORK_REGISTRY=<HOST_IP>:5000 npx tsx infra/live-bug.ts payload
```

## Keep room on the disk

Virtax keeps 20 GiB of the disk free. Below that, writes in every machine wait: commands in a fork hang and come back empty. Image builds fill the disk first.

- `df -h /` must show more than 20 GiB free. `docker builder prune` helps.
- `vx --json node list` shows `poolFree`. Each imported image keeps a disk in that pool. `vx disk list` shows them, and `vx disk remove <id>` removes one that nothing uses. Bugfork imports it again when it needs it.
