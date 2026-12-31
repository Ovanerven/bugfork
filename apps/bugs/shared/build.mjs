// Builds the production and the development image of a small service: node apps/bugs/shared/build.mjs <name> [docker build arguments]
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const [name, ...extra] = process.argv.slice(2);
const root = fileURLToPath(new URL("../../../", import.meta.url));
const bug = JSON.parse(readFileSync(`${root}apps/bugs/${name}/bug.json`, "utf8"));
const commit = createHash("sha1").update(readFileSync(`${root}apps/bugs/${name}/app/server.js`)).digest("hex").slice(0, 8);
for (const { image, node, env = {} } of new Set([bug.prod, bug.dev])) {
  const args = { BUG: name, NODE_IMAGE: node, TRACK: (bug.track ?? []).join(" "), APP_IMAGE: image, COMMIT: commit, APP_ENV: JSON.stringify(env) };
  execFileSync("docker", ["build", "-f", "apps/bugs/shared/small.Dockerfile", "-t", image,
    ...Object.entries(args).flatMap(([key, value]) => ["--build-arg", `${key}=${value}`]), ...extra, "."], { cwd: root, stdio: "inherit" });
}
