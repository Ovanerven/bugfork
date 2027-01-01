// Checks patches against saved failures on the host: npx tsx infra/trace/answer/live.ts <bug>...
// For each: the repo's own patch, the ones Claude made in the benchmark, and the wrong ones in patches/.
// "old" is the check as it was: no original error, and a status from 200 to 399.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { loadConfig } from "../../../packages/service/src/config.ts";
import { BugforkService } from "../../../packages/service/src/service.ts";
import { virtaxVm } from "../../../packages/service/src/vm.ts";

const root = new URL("../../../", import.meta.url).pathname;
const out = homedir() + "/lab-answer-results";
mkdirSync(out, { recursive: true });

function patches(bug: string) {
  const own = [`apps/bugs/${bug}/fix.patch`, `apps/bugs/${bug}/upstream.patch`, `apps/${bug}-capsule/patches/upstream-fix.patch`].find((f) => existsSync(root + f));
  const from = (dir: string) => (existsSync(root + dir) ? readdirSync(root + dir) : [])
    .filter((f) => f.endsWith(".patch") && (f.startsWith(`${bug}-`) || f.startsWith(`${bug}.`))).map((f) => `${dir}/${f}`);
  return [...(own ? [own] : []), ...from("infra/bench/runs"), ...from("infra/bench/runs-6318583"), ...from("infra/trace/answer/patches")];
}

for (const name of process.argv.slice(2)) {
  const from = JSON.parse(readFileSync(`${homedir()}/bench-bundles/${name}.json`, "utf8"));
  const config = loadConfig({ ...process.env, BUGFORK_DATA_DIR: homedir() + "/lab-answer-data", BUGFORK_DIAGNOSE: process.env.DIAGNOSE ?? "off" });
  delete (config as any).webhook;
  // Umami has no bug.json: the host's own settings name its images.
  const { prod, dev } = from.prod ? JSON.parse(readFileSync(`${root}apps/bugs/${name}/bug.json`, "utf8")) : {};
  if (prod) Object.assign(config, { appImage: from.prod, devImage: from.dev,
    replayImages: new Map([[prod.recorded, from.prod], [dev.recorded, from.dev]].filter(([r]) => r) as [string, string][]),
    ...(dev.memoryMiB ? { devMemoryMiB: dev.memoryMiB, maxMemoryMiB: Math.max(4096, dev.memoryMiB) } : {}) });
  const service = new BugforkService(config, async () => Object.assign(await virtaxVm(), { keepImage: async () => {} }));
  for (const left of service.list()) await service.discard(left.id);
  const id = service.ingest(from.bundle, from.bundle.signature, { alone: true }).record.id;
  const results: Record<string, unknown>[] = [];
  try {
    await service.reproduce(id);
    await service.drain();
    const { needs, timeline } = service.show(id);
    const reference = service.require(id).internal.reference;
    console.log(`\n## ${name}  ${needs?.verdict}  from ${reference?.from} ${reference?.why ?? ""}  ${timeline.filter((s) => s.step === "control").at(-1)?.ms} ms for the second answer`);
    if (config.diagnose) console.log(`   diagnosis: ${timeline.find((s) => s.step === "diagnose")?.detail}`);
    console.log(`   ${reference?.answers?.map((a) => `${a.status} ${a.body.slice(0, 120)}`).join("\n   ")}`);
    for (const patch of patches(name)) {
      const { machineId } = await service.fork(id, "agent", "lab");
      try {
        await service.apply(machineId, readFileSync(root + patch, "utf8"));
        const got = await service.verify(machineId, "lab");
        const old = !got.reproduced && got.status >= 200 && got.status < 400;
        const body = JSON.stringify((await service.replay(machineId, "lab")).body).slice(0, 120);
        results.push({ patch, old, passed: got.passed, status: got.status, ms: got.ms, answer: got.answer, body });
        console.log(`   ${patch.split("/").slice(-2).join("/")}  old ${old ? "pass" : "fail"}  new ${got.passed ? "pass" : "fail"}  HTTP ${got.status}  ${got.ms} ms\n      ${body}\n      ${got.answer?.message ?? "-"} ${got.answer?.leftOut?.join(", ") ?? ""}`);
        // What a person does and sees, in a process of its own: CLI=1.
        for (const more of process.env.CLI && !got.passed ? [[], ["--accept-answer"]] : []) {
          const ran = spawnSync(process.execPath, ["packages/service/bin/bugfork.js", "verify", machineId, ...more], { cwd: root, encoding: "utf8", env: { ...process.env, BUGFORK_DATA_DIR: config.dataDir } });
          console.log(`   CLI ${more.join("")} exit ${ran.status}\n${ran.stdout}${ran.stderr}`);
        }
      } catch (error) {
        results.push({ patch, error: String(error).slice(0, 400) });
        console.log(`   ${patch} ERROR ${String(error).slice(0, 400)}`);
      } finally { await service.remove(machineId, "lab"); }
    }
    writeFileSync(`${out}/${name}.json`, JSON.stringify({ name, needs, reference: { from: reference?.from, why: reference?.why }, timeline: timeline.map(({ step, ms, ok, detail }) => ({ step, ms, ok, detail })), results }, null, 1));
  } catch (error) { console.log(`## ${name} ERROR`, error); } finally { await service.discard(id); await service.close(); }
}
process.exit(0);
