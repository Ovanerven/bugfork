# LobeHub's own file, as JavaScript. We do not commit LobeHub's source.
set -e
mkdir -p packages/lobehub
wget -qO- https://raw.githubusercontent.com/lobehub/lobehub/v1.81.9/src/utils/server/geo.ts \
 | sed 's/^import { NextRequest }/import type { NextRequest }/' \
 | node -e 'process.stdout.write(require("module").stripTypeScriptTypes(require("fs").readFileSync(0, "utf8")))' >packages/lobehub/geo.js
grep -q 'timeZone: country.timezones\[0\]' packages/lobehub/geo.js
