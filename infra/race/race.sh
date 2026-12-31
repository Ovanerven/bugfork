#!/bin/bash
# The same bug, twice at once: Claude Code without Bugfork, and Claude Code with it.
#   race.sh setup <app repo>   two clean copies of the app, and the Bugfork MCP server as one file
#   race.sh rehearse <name>    both sides in the background, with times and transcripts in runs/<name>
#   race.sh film               two Terminal windows side by side, started together
#   race.sh judge <name>       tries both fixes in new forks of the production failure
# Folder, prompt, model, limits and start are the same. The only difference is the Bugfork MCP server.
# Needs BUGFORK_CAPSULE, and BUGFORK_API and BUGFORK_TOKEN for a running service (setup saves the token, readable only by you).
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
race=${RACE_DIR:-$HOME/bugfork-race}
api=${BUGFORK_API:-http://127.0.0.1:8787}
model=${RACE_MODEL:-claude-opus-5-6}

setup() {
  mkdir -p "$race/runs" "$race/tmp"
  [ -d "$race/app" ] || git clone -q --no-hardlinks "$1" "$race/app"
  npx esbuild "$here/../../packages/mcp/dist/cli.js" --bundle --platform=node --format=esm --outfile="$race/mcp.mjs" --log-level=error \
    --banner:js='import { createRequire } from "node:module"; const require = createRequire(import.meta.url);'
  (umask 077; printf %s "$BUGFORK_TOKEN" >"$race/token")
  echo '{"mcpServers":{}}' >"$race/without.json"
  cat >"$race/with.json" <<J
{"mcpServers":{"bugfork":{"command":"sh","args":["-c","BUGFORK_API=$api BUGFORK_ACTOR=claude-code BUGFORK_TOKEN=\$(cat '$race/token') exec node '$race/mcp.mjs'"]}}}
J
  cp "$here/prompt.txt" "$race/prompt.txt"
  # Neither side can read this repo, notes, keys or the other side. The answer is in this repo.
  for side in without with; do
    [ $side = with ] && other=without || other=with
    { echo '(version 1)(allow default)'
      for path in .t3 .claude/projects Documents Desktop Downloads .ssh .boxd .config/gh .aws bf-baseline; do echo "(deny file-read* file-write* (subpath \"$HOME/$path\"))"; done
      echo "(deny file-read* file-write* (subpath \"/private/tmp/claude-501\") (subpath \"$race/$other\") (subpath \"$race/runs\"))"
      [ $side = with ] || echo "(deny file-read* (literal \"$race/token\") (literal \"$race/with.json\"))(deny network-outbound (remote tcp \"localhost:${api##*:}\"))"
      echo "(allow file-read* file-write* (regex #\"^$HOME/\\.claude/projects/[^/]*bugfork-race\"))"
    } >"$race/$side.sb"
  done
}

fresh() { for side in without with; do rm -rf "${race:?}/$side"; mkdir "$race/$side"; git clone -q --no-hardlinks "$race/app" "$race/$side/app"; done; rm -f "$race/go"; }

# agent <without|with> [claude options]
agent() {
  local side=$1; shift
  cd "$race/$side/app"
  exec env -i HOME="$HOME" USER="$USER" LOGNAME="$USER" SHELL=/bin/zsh PATH="$PATH" LANG=en_US.UTF-8 TERM="${TERM:-xterm-256color}" COLORTERM=truecolor \
    TMPDIR="$race/tmp" CLAUDE_CODE_TMPDIR="$race/tmp" NPM_CONFIG_BEFORE="${RACE_BEFORE:-2026-12-01}" \
    sandbox-exec -f "$race/$side.sb" claude --model "$model" --mcp-config "$race/$side.json" --strict-mcp-config --setting-sources "" \
    --disallowedTools "WebSearch WebFetch Agent Task" --dangerously-skip-permissions "$@"
}

rehearse() {
  local out=$race/runs/$1; mkdir -p "$out"; fresh
  for side in without with; do
    (agent $side -p "$(cat "$race/prompt.txt")" --no-session-persistence --max-budget-usd 3 --output-format stream-json --verbose >"$out/$side.jsonl" 2>"$out/$side.err" </dev/null) &
  done
  wait || true
  for side in without with; do
    git -C "$race/$side/app" add -A -N && git -C "$race/$side/app" diff >"$out/$side.patch"
    tail -1 "$out/$side.jsonl" | node -e 'const r=JSON.parse(require("fs").readFileSync(0));console.log(process.argv[1].padEnd(8),r.subtype,Math.round(r.duration_ms/1000)+" s",r.num_turns+" turns","$"+r.total_cost_usd.toFixed(2))' $side
  done
}

window() { # side, left edge, right edge
  osascript >/dev/null <<A
tell application "Terminal"
  activate
  do script "clear; '$here/race.sh' _wait $1"
  set bounds of front window to {$2, 40, $3, ${RACE_HEIGHT:-900}}
  set font size of front window to ${RACE_FONT:-15}
end tell
A
}

film() {
  fresh
  local width=${RACE_WIDTH:-1440}
  window without 0 $((width / 2)); window with $((width / 2)) "$width"
  read -rp "Start the screen recording, then press Enter here to start both sides. "
  touch "$race/go"
}

judge() {
  local auth="authorization: Bearer $(cat "$race/token")" out=$race/runs/$1 machine
  mkdir -p "$out"
  for side in without with; do
    [ -e "$out/$side.patch" ] || { git -C "$race/$side/app" add -A -N && git -C "$race/$side/app" diff >"$out/$side.patch"; } # after film
    machine=$(curl -sf -H "$auth" -H 'content-type: application/json' -d '{"purpose":"agent","by":"judge"}' "$api/api/capsules/$BUGFORK_CAPSULE/forks" | node -pe 'JSON.parse(require("fs").readFileSync(0)).machineId')
    node -e 'process.stdout.write(JSON.stringify({patch:require("fs").readFileSync(process.argv[1],"utf8")}))' "$out/$side.patch" |
      curl -s -H "$auth" -H 'content-type: application/json' -d @- "$api/api/forks/$machine/apply" >"$out/$side.apply"
    curl -s -X POST -H "$auth" "$api/api/forks/$machine/verify" >"$out/$side.verify"
    curl -s -X DELETE -H "$auth" "$api/api/forks/$machine" >/dev/null
    printf '%-8s ' $side; node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1]));console.log(r.passed===undefined?JSON.stringify(r):`${r.passed?"fixes":"does not fix"} the production failure: HTTP ${r.status}`)' "$out/$side.verify"
  done
}

case ${1:-} in
  setup | rehearse | judge) "$@" ;;
  film) film ;;
  _wait)
    [ "$2" = with ] && echo "Claude Code + Bugfork" || echo "Claude Code"
    while [ ! -e "$race/go" ]; do sleep 0.05; done
    clear; agent "$2" "$(cat "$race/prompt.txt")" ;;
  *) sed -n '2,8p' "$0"; exit 1 ;;
esac
