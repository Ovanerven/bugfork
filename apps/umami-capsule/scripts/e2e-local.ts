// Stand-in for a Virtax machine: the same guest requests as @capsule/service, sent with `docker exec`.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import type { BundleV1 } from "@capsule/contract";
import { replayRequest, seed, waitHealthy } from "../../../packages/service/src/guest.ts";
import type { Vm } from "../../../packages/service/src/vm.ts";

const bundle = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as BundleV1;
const name = "capsule-umami-e2e";
const token = "e2e-token";
const port = 8080;

const docker = (args: string[], input?: string) => {
  const ran = spawnSync("docker", args, { input, encoding: "utf8", maxBuffer: 1 << 26 });
  return { code: ran.status ?? 1, stdout: ran.stdout, stderr: ran.stderr };
};
const vm = {
  exec: async (id: string, argv: string[], o: { input?: string } = {}) => docker(["exec", "-i", "-w", "/app", id, ...argv], o.input),
} as unknown as Vm;
const sh = (command: string, input?: string) => {
  const ran = docker(["exec", "-i", "-w", "/app", name, "sh", "-c", command], input);
  assert.equal(ran.code, 0, `${command}\n${ran.stderr}`);
  return ran.stdout.trim();
};
const since = (from: number) => ((performance.now() - from) / 1000).toFixed(1) + " s";

async function replay(label: string) {
  await seed(vm, name, port, token, bundle.state);
  const got = await replayRequest(vm, name, port, "trigger", bundle.trigger);
  console.log(`${label}: HTTP ${got.status}, fingerprint ${got.headers["x-capsule-fingerprint"] ?? "none"}`);
  console.log("  " + got.body.slice(0, 200));
  return got;
}

docker(["rm", "-f", name]);
try {
  let from = performance.now();
  execFileSync("docker", ["run", "-d", "--name", name, "--network", "none", "--cpuset-cpus", "0,1", "--memory", "2g",
    "-e", "CAPSULE_MODE=replay", "-e", "CAPSULE_TOKEN=" + token, "capsule-umami:3.4.1"]);
  console.log("health:", JSON.stringify(await waitHealthy(vm, name, port, 60)), `(boot ${since(from)})`);
  console.log(`bundle ${bundle.id}: ${bundle.error.name}, fingerprint ${bundle.error.fingerprint}`);

  const before = await replay("replay");
  assert.equal(before.status, 500);
  assert.equal(before.headers["x-capsule-fingerprint"], bundle.error.fingerprint);

  console.log("pg_timezone_names like %buenos%:",
    sh(`psql -At -h 127.0.0.1 -U postgres -d umami -c "select name from pg_timezone_names where name ilike '%buenos%'"`));

  from = performance.now();
  sh("capsule-restart");
  console.log(`capsule-restart, sources unchanged: ${since(from)}`);

  sh("git apply -", readFileSync(new URL("../patches/upstream-fix.patch", import.meta.url), "utf8"));
  console.log(sh("git diff --stat"));
  from = performance.now();
  sh("capsule-restart");
  console.log(`capsule-restart with rebuild: ${since(from)}`);
  await waitHealthy(vm, name, port, 60);

  const after = await replay("replay after upstream fix");
  assert.equal(after.status, 200);

  from = performance.now();
  sh("echo '// cold-cache check' >> src/lib/date.ts && capsule-restart");
  console.log(`second rebuild: ${since(from)}`);
  console.log("PASS");
} finally {
  docker(["rm", "-f", name]);
}
