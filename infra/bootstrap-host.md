# Bootstrap a boxd host for Repro Capsule

One boxd machine runs Virtax (control, worker, ingress), the app image registry and the capsule
service. Commands marked **laptop** run on your computer, **host** on the boxd machine.

See the [measured boxd run](killtest/RESULTS.md). Check the prerequisites in step 2 before installing.
The host examples assume this repo is checked out at `~/capsule`. Substitute your own host IP,
network interface and repository URL wherever you see angle brackets.

## 1. Create the host (laptop)

```bash
boxd machine new capsule-host --vcpu 4 --memory 16G --auto-suspend-timeout=0 --auto-hibernate-timeout=0
ssh capsule-host.boxd true        # the boxd CLI keeps this alias in ~/.ssh/config
```

For the first test add `--auto-destroy-timeout=14400` (destroyed 4 h after it starts, for good).
The machine costs money while it runs: `boxd manage usage`, and `boxd machine pause capsule-host`
between sessions (a paused host runs nothing, the capsule service included).

## 2. Kill test (host, `ssh capsule-host.boxd`)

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
mkdir -p ~/capsule-cluster && cd ~/capsule-cluster
curl -fsSL https://storage.googleapis.com/virtax-releases/install-virtax-install.sh | sh
cp /path/to/repro-capsule/infra/cluster.toml.example cluster.toml     # fill in the placeholders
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
ssh capsule-host.boxd 'install -m 600 /dev/null ~/.virtax-api-key && cat > ~/.virtax-api-key' < ~/capsule-cluster/.virtax-state/api-key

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
git clone <repo-url> ~/capsule && cd ~/capsule
# The commit production runs. The tag and APP_COMMIT must equal bundle.app.commit, character for character.
COMMIT=$(git rev-parse HEAD)
docker build -f apps/ledgerly/Dockerfile --build-arg APP_COMMIT=$COMMIT -t localhost:5000/ledgerly:$COMMIT .
docker push localhost:5000/ledgerly:$COMMIT
```

For **Umami #4739**, use this build instead of the Ledgerly commands. Start in the repo root on the host.
The two tags refer to the same build so capture and replay fingerprints are comparable.

```bash
cd ~/capsule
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

## 6. The capsule service (host)

```bash
cd ~/capsule && npm ci        # Node 22.12 or later
install -m 600 /dev/null ~/capsule.env
cat > ~/capsule.env <<ENV
VIRTAX_API=<HOST_IP>
VIRTAX_API_KEY=$(cat ~/.virtax-api-key)
CAPSULE_APP_IMAGE=<HOST_IP>:5000/ledgerly
CAPSULE_INGEST_SECRET=$(openssl rand -hex 32)
CAPSULE_TOKEN=$(openssl rand -hex 32)
CAPSULE_HOST=127.0.0.1
CAPSULE_DATA_DIR=$HOME/capsule-data
CAPSULE_CONSOLE_ORIGIN=http://localhost:5173
ENV
```

For Umami, change the image line in `~/capsule.env` to `CAPSULE_APP_IMAGE=<HOST_IP>:5000/capsule-umami`
and add the following settings before starting the service.

```ini
CAPSULE_RESTART_CMD=capsule-restart
CAPSULE_HEALTH_TIMEOUT_SEC=180
CAPSULE_PREWARM_COMMITS=559e3c607c23d2c72d9bd4f6481bda428255323c
```

| Variable | Default | |
|---|---|---|
| `CAPSULE_APP_IMAGE` | none | without a tag, `:<bundle.app.commit>` is added |
| `CAPSULE_INGEST_SECRET` | none | the same value the SDK signs with |
| `CAPSULE_TOKEN` | none | bearer token for the API; `serve` will not start without it |
| `CAPSULE_HOST` / `CAPSULE_PORT` | `127.0.0.1` / `8787` | |
| `CAPSULE_CONSOLE_ORIGIN` | `http://localhost:5173` | comma-separated CORS origins |
| `CAPSULE_DATA_DIR` | `./.capsule-data` | set it, so that the CLI and the service see the same data |
| `CAPSULE_TTL_DAYS` | `7` | |
| `CAPSULE_APP_PORT` | `8080` | |
| `CAPSULE_CPUS` / `CAPSULE_MEMORY_GIB` | `2` / `2` | per machine |
| `CAPSULE_SOURCE_AFTER_CAPTURE` | `remove` | `remove`, `stop` or `keep` |
| `CAPSULE_HEALTH_TIMEOUT_SEC` | `60` | |
| `CAPSULE_SWEEP_SEC` | `60` | TTL sweep interval |
| `CAPSULE_RESTART_CMD` | `ledgerly-restart` | run in a fork by verify, to load the code on disk |
| `CAPSULE_PREWARM_COMMITS` | none | comma-separated commits whose app image `serve` imports at start, so the first capsule after a host restart skips the cold image import (72 s cold vs 44 ms warm, measured) |
| `CAPSULE_REGISTRY_CREDENTIAL` | none | id of a saved credential, for a private remote registry |

Run it under systemd:

```bash
sudo tee /etc/systemd/system/capsule.service >/dev/null <<UNIT
[Unit]
Description=Repro Capsule service
After=network-online.target

[Service]
User=$USER
WorkingDirectory=$HOME/capsule/packages/service
EnvironmentFile=$HOME/capsule.env
ExecStart=$(command -v node) bin/capsule.js serve
Restart=on-failure

[Install]
WantedBy=multi-user.target
UNIT
sudo systemctl daemon-reload && sudo systemctl enable --now capsule
journalctl -u capsule -f
```

Or in tmux: `tmux new -s capsule 'set -a; . ~/capsule.env; node ~/capsule/packages/service/bin/capsule.js serve'`.

The CLI needs the same environment; a shell function gives it:

```bash
capsule() ( set -a; . ~/capsule.env; exec node ~/capsule/packages/service/bin/capsule.js "$@" )
```

## 7. Connect privately (laptop)

```bash
ssh -N -L 8787:127.0.0.1:8787 capsule-host.boxd
```

In another terminal, use `export CAPSULE_API=http://127.0.0.1:8787` and supply the matching
`CAPSULE_TOKEN` through your environment. The SDK endpoint on the laptop is
`http://127.0.0.1:8787/api/ingest`. Keep both service and control ports private.

For the synthetic Umami stacks on the **host**, use the signed file path below to keep the service on
loopback. The app writes a capture to disk and the CLI ingests it into the service's data directory.
The running console follows the same records. The Compose app receives only its own capture settings.

```bash
cd ~/capsule
(
  . ~/capsule.env
  export CAPSULE_INGEST_SECRET
  export CAPSULE_HMAC_KEY="$(openssl rand -hex 32)"
  unset CAPSULE_ENDPOINT
  apps/umami-capsule/scripts/seed-demo.sh
)
apps/umami-capsule/scripts/trigger.sh prod
capsule reproduce "$(ls -t apps/umami-capsule/.local/prod/cap_*.json | head -1)"
apps/umami-capsule/scripts/trigger.sh dev
```

## 8. First real run: check these

1. `capsule reproduce <bundle.json>` ends in `SAME ERROR REPRODUCED`.
2. `capsule fork <id>`, then over the API `exec` `["curl","-m","5","https://example.com"]` fails (egress off).
3. A second fork and a `capsule reset` work while the first fork runs (disks are copied).
   `POST /api/forks/<machineId>/verify` answers `passed: false, reproduced: true` on an unpatched
   fork, and `passed: true` once the fix is applied.
4. The app's in-memory state survives: a replay in a fork returns the same fingerprint.
5. `vx machine list`, `vx disk list`, `vx point list` after `capsule purge`: nothing of the capsule is left.
