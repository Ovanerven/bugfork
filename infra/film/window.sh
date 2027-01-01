#!/bin/bash
# window.sh <race folder>   opens one real iTerm window with two panes: Claude Code, and Claude Code with Bugfork
# PANES=1 opens only the pane with Bugfork.
# macOS asks once if your terminal may control iTerm. Size: X, Y, W, H (points) and FONT.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); race=$1; x=${X:-0} y=${Y:-38} w=${W:-1710} h=${H:-962}
profiles="$HOME/Library/Application Support/iTerm2/DynamicProfiles"; mkdir -p "$profiles"
python3 - "$profiles/bugfork-film.json" "${FONT:-15}" <<'P'
import json, sys
c = lambda h, a=1: dict(zip(("Red Component", "Green Component", "Blue Component"), (int(h[i:i+2], 16) / 255 for i in (0, 2, 4)))) | {"Alpha Component": a, "Color Space": "sRGB"}
json.dump({"Profiles": [{"Name": "Bugfork film", "Guid": "bugfork-film", "Normal Font": f"Menlo-Regular {sys.argv[2]}", "Use Non-ASCII Font": False,
  "Background Color": c("14181d"), "Foreground Color": c("e4e9ee"), "Bold Color": c("ffffff"), "Cursor Color": c("e4e9ee"), "Ansi 4 Color": c("8abaff"),
  "Use Separate Colors for Light and Dark Mode": False, "Allow Title Setting": True, "Title Components": 1, "Custom Command": "No", "Prompt Before Closing 2": 0, "Silence Bell": True, "Unlimited Scrollback": True, "Transparency": 0,
  "Badge Color": c("8abaff", 0.95), "Badge Max Width": 0.24, "Badge Max Height": 0.09, "Badge Right Margin": 14, "Badge Top Margin": 10, "Show Status Bar": False}]}, open(sys.argv[1], "w"))
P
sleep 2
run() { printf 'clear; exec env DRY=%s python3 %q %q %s %q %s' "'${DRY:-}'" "$here/type.py" "$race" "$1" "$2" "$3"; }
osascript - "$(run without "Claude Code" claude-code)" "$(run with "Claude Code with Bugfork" with-bugfork)" $x $y $((x + w)) $((y + h)) "${PANES:-2}" <<'A'
on run {leftRun, rightRun, x1, y1, x2, y2, panes}
  with timeout of 30 seconds
    tell application "iTerm2"
      activate
      set w to (create window with profile "Bugfork film")
      set bounds of w to {x1 as integer, y1 as integer, x2 as integer, y2 as integer}
      set a to current session of current tab of w
      set b to a
      if panes is "2" then tell a to set b to (split vertically with profile "Bugfork film")
      delay 1
      if panes is "2" then tell a to write text leftRun
      tell b to write text rightRun
      return id of w
    end tell
  end timeout
end run
A
