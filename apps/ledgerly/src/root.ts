import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/** Directory that stack frames and fingerprints are relative to. */
export const APP_ROOT = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");

export function appCommit(env: NodeJS.ProcessEnv = process.env): string {
  if (env.CAPSULE_COMMIT) return env.CAPSULE_COMMIT;
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: APP_ROOT, stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .trim();
  } catch {
    return "unknown";
  }
}
