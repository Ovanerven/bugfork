// Local check of one bug, without Virtax: npx tsx apps/bugs/shared/e2e.ts <name>
// 1. production container: trigger.mjs makes the request fail and the SDK writes a bundle
// 2. replay container, no network: seed, trail and trigger give the same fingerprint
// 3. development container: the same bundle does not fail
// 4. fix.patch, or else upstream.patch, + capsule-restart in the replay container: seed, trail and trigger pass.
//    With both, upstream.patch is tried first and has to fail: the README of that bug says why.
// With "history" in bug.json, step 3 leaves out the earlier requests instead of changing the environment.
// With "needsVm" in bug.json the failure cannot happen in a local container. Then this only checks, with the
// bundle made by hand in local-bundle.json, that its request passes in all three containers and after the patch.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { BundleV1 } from "@bugfork/contract";
import { replayRequest, seed, waitHealthy } from "../../../packages/service/src/guest.ts";
import type { Vm } from "../../../packages/service/src/vm.ts";

const name = process.argv[2]!;
const dir = new URL(`../${name}/`, import.meta.url);
/** Images and extra `docker run` arguments of the two environments. */
const bug = JSON.parse(readFileSync(new URL("bug.json", dir), "utf8")) as { status: number; needsVm?: boolean; history?: boolean; control?: string; prod: Env; dev: Env };
interface Env { image: string; docker?: string[] }

const docker = (args: string[], input?: string) => {
  const ran = spawnSync("docker", args, { input, encoding: "utf8", maxBuffer: 1 << 26 });
  return { code: ran.status ?? 1, stdout: ran.stdout, stderr: ran.stderr };
};
const must = (args: string[], input?: string) => {
  const ran = docker(args, input);
  assert.equal(ran.code, 0, `docker ${args.slice(0, 6).join(" ")}: ${ran.stderr}${ran.stdout}`);
  return ran.stdout.trim();
};
const vm = { exec: async (id: string, argv: string[], o: { input?: string } = {}) => docker(["exec", "-i", "-w", "/app", id, ...argv], o.input) } as unknown as Vm;
const container = (role: string) => `bug-${name}-${role}`;
const since = (from: number) => `${Math.round(performance.now() - from)} ms`;

async function boot(role: string, env: Env, args: string[]) {
  const from = performance.now();
  must(["run", "-d", "--name", container(role), "--memory", "2g", ...args, ...(env.docker ?? []), env.image]);
  await waitHealthy(vm, container(role), 8080, 60);
  console.log(`${role}: ${env.image} healthy after ${since(from)}`);
}

async function replay(role: string, bundle: BundleV1) {
  await seed(vm, container(role), 8080, "e2e-token", bundle.state);
  for (const request of bundle.trail) {
    const got = await replayRequest(vm, container(role), 8080, "trail", request);
    console.log(`  trail ${request.method} ${request.path} ${got.status} (prod ${request.status})`);
  }
  const got = await replayRequest(vm, container(role), 8080, "trigger", bundle.trigger);
  console.log(`  trigger ${bundle.trigger.method} ${bundle.trigger.path} ${got.status} ${got.headers["x-capsule-fingerprint"] ?? ""} ${got.body.slice(0, 160)}`);
  return got;
}

const roles = ["prod", "replay", "dev"];
const clean = () => docker(["rm", "-f", "-v", ...roles.map(container)]);
clean();
try {
  await boot("prod", bug.prod, ["-p", "127.0.0.1::8080"]);
  const port = must(["port", container("prod"), "8080"]).split(":").pop();
  must(["exec", container("prod"), "sh", "-c", "rm -f /captures/*"]);
  const fired = spawnSync(process.execPath, [new URL("trigger.mjs", dir).pathname, `http://127.0.0.1:${port}`], { encoding: "utf8" });
  console.log(fired.stdout.trim(), fired.stderr.trim());
  const isolated = (at: string) => ["--network", "none", "-e", "CAPSULE_MODE=replay", "-e", "CAPSULE_TOKEN=e2e-token", "-e", "CAPSULE_CLOCK=" + at];
  const patched = async (file: string, bundle: BundleV1) => {
    must(["exec", container("replay"), "git", "-C", "/app", "checkout", "-q", "."]);
    must(["exec", "-i", "-w", "/app", container("replay"), "git", "apply", "-"], readFileSync(new URL(file, dir), "utf8"));
    const from = performance.now();
    must(["exec", container("replay"), "capsule-restart"]);
    console.log(`capsule-restart with ${file}: ${since(from)}`);
    return (await replay("replay", bundle)).status;
  };
  const own = existsSync(new URL("fix.patch", dir));

  if (bug.needsVm) {
    const bundle = JSON.parse(readFileSync(new URL("local-bundle.json", dir), "utf8")) as BundleV1;
    const live = await replayRequest(vm, container("prod"), 8080, "trigger", bundle.trigger);
    assert.ok(live.status < 400, `the request fails in the local production container: HTTP ${live.status}`);
    await boot("replay", bug.prod, isolated(bundle.createdAt));
    assert.ok((await replay("replay", bundle)).status < 400, "replay of the hand-made bundle fails");
    await boot("dev", bug.dev, isolated(bundle.createdAt));
    assert.ok((await replay("dev", bundle)).status < 400, "the development environment fails");
    assert.ok(await patched(own ? "fix.patch" : "upstream.patch", bundle) < 400, "the patched app fails");
    console.log("PASS (local part only: the failure itself needs a VM)");
  } else {
    assert.equal(fired.status, 0, "trigger.mjs failed");
    await new Promise((r) => setTimeout(r, 1500));
    const local = new URL(".local/", dir);
    rmSync(local, { recursive: true, force: true });
    mkdirSync(local, { recursive: true });
    must(["cp", `${container("prod")}:/captures/.`, local.pathname]);
    const files = readdirSync(local).filter((f) => f.startsWith("cap_"));
    assert.equal(files.length, 1, `expected one bundle, got ${files.length}`);
    const bundle = JSON.parse(readFileSync(new URL(files[0]!, local), "utf8")) as BundleV1;
    writeFileSync(new URL("bundle.json", local), JSON.stringify(bundle, null, 2));
    console.log(`bundle ${bundle.id}: ${bundle.error.name} ${bundle.error.fingerprint}, trail ${bundle.trail.length}`);
    console.log(bundle.error.stack);

    await boot("replay", bug.prod, isolated(bundle.createdAt));
    const failed = await replay("replay", bundle);
    assert.equal(failed.status, bug.status);
    assert.equal(failed.headers["x-capsule-fingerprint"], bundle.error.fingerprint);

    // With "history" or "control" the environment is the same, and the control changes the requests or the rows.
    if (bug.history) assert.ok(bundle.trail.length, "the bundle has no earlier requests");
    const other = bug.history ? { ...bundle, trail: [] }
      : bug.control ? ((await import(new URL(bug.control, dir).href)).default as (b: BundleV1) => BundleV1)(structuredClone(bundle)) : bundle;
    await boot("dev", bug.dev, isolated(bundle.createdAt));
    assert.ok((await replay("dev", other)).status < 400, "the control also fails");

    if (existsSync(new URL("upstream.patch", dir))) {
      const upstream = await patched("upstream.patch", bundle);
      assert.equal(upstream < 400, !own, `upstream.patch ended in HTTP ${upstream}`);
    }
    if (own) assert.ok(await patched("fix.patch", bundle) < 400, "fix.patch does not pass");
    console.log("PASS");
  }
} catch (error) {
  for (const role of roles) console.error(`--- ${role}\n` + docker(["exec", container(role), "tail", "-n", "30", "/var/log/capsule-app.log"]).stdout + docker(["logs", "--tail", "20", container(role)]).stderr);
  throw error;
} finally {
  clean();
}
