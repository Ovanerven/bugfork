import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { SECRET } from "./harness.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "capsule-cli-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const capsule = (...args: string[]) =>
  new Promise<{ code: number; out: string }>((resolve) =>
    execFile(process.execPath, ["bin/bugfork.js", ...args], { cwd: root, env: { PATH: process.env.PATH!, BUGFORK_DATA_DIR: dir, BUGFORK_INGEST_SECRET: SECRET } }, (error, stdout, stderr) =>
      resolve({ code: error ? Number(error.code) : 0, out: stdout + stderr })),
  );

describe("Bugfork CLI", () => {
  it("reproduces a bundle file and prints the timeline", async () => {
    const run = await capsule("reproduce", "fixtures/ledgerly-bundle.json", "--fake");
    expect(run.out).toContain("SIMULATED CLUSTER");
    for (const step of ["IMAGE", "BOOT", "SEED", "REPLAY", "VERIFY", "CAPTURE"]) expect(run.out).toContain(step);
    expect(run.out).toContain("SAME ERROR REPRODUCED");
    expect(run.out).toContain("███");
    expect(run.code).toBe(0);
    const again = await capsule("reproduce", "fixtures/ledgerly-bundle.json", "--fake");
    expect(again.out).toContain("use --replace");
    expect(again.code).toBe(1);
  }, 30_000);

  it("explains itself", async () => {
    expect((await capsule("--help")).out).toContain("purge --subject");
  }, 30_000);
});
