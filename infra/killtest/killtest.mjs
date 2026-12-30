// Virtax kill test: does in-memory state survive a fork, does the source keep running,
// is egress really off on the fork, and is the machine-id duplicated (virtax#2352)?
import { connect, GiB } from "virtax";

const t = async (label, fn) => { const s = performance.now(); const r = await fn(); console.log(`${label.padEnd(34)} ${(performance.now() - s).toFixed(0).padStart(6)} ms`); return r; };
const dec = (b) => new TextDecoder().decode(b).trim();
const client = await connect();
const { device } = client.machine;
const sh = async (m, cmd) => { const r = await client.machine.exec(m, ["sh", "-c", cmd], { timeout: 30 }); return `${r.code}: ${dec(r.output)}`; };

const net = (await client.network.list()).find((n) => n.name === "killtest") ?? await client.network.create({ name: "killtest" });
const image = await t("image node:22-alpine", () => client.image.oci("docker.io/library/node:22-alpine"));
const src = await t("create source (egress on)", () => client.machine.create({ name: "kt-source", cpus: 1, memory: GiB(1), from: image, devices: [device.net({ name: "main", network: net, egress: true })], command: ["sleep", "infinity"] }));
await t("until running", () => client.machine.until(src, "running"));

// a process that keeps a counter in memory only
await client.machine.fs.write(src, "/srv.js", "let n=0;require('http').createServer((q,s)=>s.end(String(++n))).listen(8080)", { mode: 0o644 });
console.log("start server:", await sh(src, "nohup node /srv.js >/dev/null 2>&1 & sleep 1; echo started"));
for (let i = 0; i < 4; i++) await sh(src, "wget -qO- 127.0.0.1:8080");
console.log("source counter now:", await sh(src, "wget -qO- 127.0.0.1:8080"), "(expect 5)");
console.log("source egress:", await sh(src, "wget -q -T 5 -O /dev/null https://example.com && echo REACHED || echo BLOCKED"));

const point = await t("capture point (wait)", () => client.machine.capture(src, { name: "kt-point" }, { wait: true }));
const boot = await t("disk copy of point boot", () => client.disk.copy(point.disks["boot"], { name: "kt-fork-root" }));
const from = await client.image.point(point, { disk: boot });
const fork = await t("create fork (egress false)", () => client.machine.create({ name: "kt-fork", from, devices: [device.net({ name: "main", network: net, egress: false })] }));
await t("fork until running", () => client.machine.until(fork, "running"));

console.log("fork counter:", await sh(fork, "wget -qO- 127.0.0.1:8080"), "(expect 6 = memory survived)");
console.log("source counter:", await sh(src, "wget -qO- 127.0.0.1:8080"), "(expect 6, independent)");
console.log("fork egress:", await sh(fork, "wget -q -T 5 -O /dev/null https://example.com && echo REACHED || echo BLOCKED"), "(expect BLOCKED)");
console.log("fork egress by IP:", await sh(fork, "wget -q -T 5 -O /dev/null http://1.1.1.1 && echo REACHED || echo BLOCKED"));
console.log("machine-id source:", await sh(src, "cat /etc/machine-id 2>/dev/null || echo none"), " fork:", await sh(fork, "cat /etc/machine-id 2>/dev/null || echo none"));

// second fork from the same point: the "reset" path
const boot2 = await client.disk.copy(point.disks["boot"], { name: "kt-fork2-root" });
const fork2 = await t("reset = fork #2 from same point", async () => { const m = await client.machine.create({ name: "kt-fork2", from: await client.image.point(point, { disk: boot2 }), devices: [device.net({ name: "main", network: net, egress: false })] }); await client.machine.until(m, "running"); return m; });
console.log("fork2 counter:", await sh(fork2, "wget -qO- 127.0.0.1:8080"), "(expect 6 again)");

if (!process.env.KEEP) {
  for (const m of [fork2, fork, src]) { await client.machine.stop(m, { force: true, wait: true }).catch(() => {}); await client.machine.remove(m, { disks: "all" }).catch((e) => console.log("rm", m.name, e.message)); }
  await client.point.remove(point).catch((e) => console.log("rm point", e.message));
  console.log("cleaned up");
}
await client.close();
