# @bugfork/mcp

A stdio MCP server for investigating Bugfork capsules in isolated forks. The agent runs locally. The service runs the commands inside the fork.

## From a checkout

Install and build from the monorepo root with Node 22 or newer.

```sh
npm install
npm run build -w @bugfork/mcp
npm test -w @bugfork/mcp
node packages/mcp/dist/cli.js --fake
```

The last command waits for MCP input on stdin. For an interactive demo, register it with a client from the monorepo root.

```sh
claude mcp add bugfork -- node "$PWD/packages/mcp/dist/cli.js" --fake
# or
codex mcp add bugfork -- node "$PWD/packages/mcp/dist/cli.js" --fake
```

## Connect to a service

Set `BUGFORK_API` to the service base URL without `/api`, for example `http://127.0.0.1:8787`. Supply `BUGFORK_TOKEN` through the host environment. Use HTTPS or a trusted tunnel for a remote host. Optional `BUGFORK_ACTOR` labels new agent forks and defaults to `mcp`. Keep credentials out of prompts and repository files.

**Claude Code** inherits these variables from its launching shell. For a local build, use the registration command above without `--fake`. Once the package is published or locally installed, use the package bin directly.

```sh
claude mcp add bugfork -- npx @bugfork/mcp
```

**Codex** can forward the environment explicitly. In `~/.codex/config.toml`, use the following configuration for a local build.

```toml
[mcp_servers.bugfork]
command = "node"
args = ["/absolute/path/to/bugfork/packages/mcp/dist/cli.js"]
env_vars = ["BUGFORK_API", "BUGFORK_TOKEN", "BUGFORK_ACTOR"]
```

For the published package, set `command = "npx"` and `args = ["-y", "@bugfork/mcp"]` instead.

## Investigation loop

Two calls are enough for most bugs: `capsule_show`, and after the edit in your own clone `capsule_verify` with `checkout`. The other tools are for looking inside the machine.

All tools except `capsule_list` and `capsule_show` need a capsule `id`. The fork is made at the first use, and is private to this server process and capsule. Calls for the same capsule run in order, including across a reset.

| Tool | Purpose |
| --- | --- |
| `capsule_list` | Find capsule ids by app, error and status, with the occurrence count and verdict when known. |
| `capsule_show` | Without an `id`: the only capsule, or the list. Read first what the bug needs: `summary`, `needs`, `matched`, `environment` and `occurrences`. Then the error, trail summary, state row counts, redaction report and timeline. |
| `capsule_fork` | Create or reuse an agent fork of a captured point. |
| `capsule_replay` | Resend only the trigger to the running app, to see the failure. It does not load edits. |
| `capsule_exec` | Run an `argv` array with optional `timeoutSec` (1–600, default 60). A fork has no network, so npm runs offline and says so at once. Output clips at 8,000 characters per stream. |
| `capsule_read` | Read the complete file at `path`. |
| `capsule_write` | Replace `path` with the full `content`, then verify. |
| `capsule_verify` | The real pass/fail check. Restart the app on the current code, seed again, replay the trail and the trigger. With `checkout`, the absolute path of your clone, it first brings your uncommitted changes, new files included, into a clean fork. Untracked `.env` files, keys and agent settings stay on your computer. `passed` means the trigger answered 2xx or 3xx without the original error. |
| `capsule_apply` | Apply a unified diff (`patch`) to /app with `git apply`. |
| `capsule_reset` | New fork at the original failing moment. Changes are carried over by default; `keep_changes: false` discards them. Subsequent calls use the new machine id automatically. |
| `capsule_diff` | Retrieve the /app patch against the captured commit. |
| `capsule_close` | Destroy the current fork and forget the mapping. The fork's verified diff is gone afterwards. |

A new process starts with no mappings. The service manages TTL cleanup.

## What the bug needs

After the failure is reproduced, the service runs it again under other conditions. `needs.verdict` says what it depends on, and `summary` puts that in one sentence.

| Verdict | Meaning |
| --- | --- |
| `environment` | The same error did not appear in the developer's environment. Look at the environment, not only the code. |
| `history` | It depends on the earlier requests. Look at the state they leave behind. |
| `not-isolated` | The cause was not isolated. |

A record without control runs has no `summary`.

The loop: read what the bug needs, edit in your clone, verify with `checkout`. If it fails, look at the live state with `capsule_replay` and `capsule_exec`, edit and verify again. Without a clone, edit in the fork with `capsule_write`.

When verify passes, leave the fork open and run `bugfork pr <id>` yourself. It opens a pull request from exactly the diff that passed. Any edit after that needs a new `capsule_verify`. No tool opens the pull request: a person decides. Use `capsule_close` when you are done with the fork.

Verify changes the fork's database and memory. Reset brings the failing moment back.

## Synthetic walkthrough

Ask the client to list capsules, show the Ledgerly error, fork it and replay the 500. The demo says it fails only after the earlier requests. Read `/app/src/billing.js`. In the demo, insert `priceCache.delete(tenant.id);` after `tenant.plan = plan;` and change `const factor = 100;` to `const factor = 10 ** exponents[tenant.currency];`. Write the file, verify (passed) and read the diff. The demo has no pull request to open, so close the fork.

The fake recognizes this specific edit. Like a real process, its replay runs the old code until verify. It simulates `pwd`, `ls`, `cat` and an offline `curl` and never runs supplied code. Its fixture, control runs, timings and signature placeholder are illustrative. Separate fake processes have separate state. Use the same HTTP service for the console and MCP server to watch real activity.
