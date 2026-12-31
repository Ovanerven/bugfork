import { fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { HttpBackend } from "@bugfork/mcp/backend";
import { sign } from "@bugfork/sdk";
import { consoleServer } from "../apps/console/dist/server.js";

const bundle = JSON.parse(await readFile("packages/service/fixtures/umami-bundle.json", "utf8"));
const key = randomBytes(32).toString("hex");
bundle.signature = sign(bundle, key); // Only this run can ingest. Leave the fixture intact.
const host = "127.0.0.1";
const apiPort = Number(process.env.BUGFORK_PORT || 8787);
const api = `http://${host}:${apiPort}`;
const port = Number(process.env.PORT || 4310);
const token = "local-synthetic-demo"; // Public marker for this loopback-only fake backend.
const backend = new HttpBackend(api, token);
const ui = consoleServer(backend, true);
const dir = await mkdtemp(join(tmpdir(), "bugfork-"));
const service = fork("packages/service/bin/bugfork.js", ["serve", "--fake"], {
  execArgv: [],
  env: {
    PATH: process.env.PATH,
    BUGFORK_HOST: host, BUGFORK_PORT: String(apiPort),
    BUGFORK_DATA_DIR: dir, BUGFORK_REPLAY_IMAGES: '{"postgres:17.12-trixie":"registry.invalid/umami:3.4.1"}',
    BUGFORK_INGEST_SECRET: key, BUGFORK_TOKEN: token,
  },
});
const exited = once(service, "exit");
const stop = () => service.kill("SIGTERM");
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

async function start() {
  await once(service, "message", { signal: AbortSignal.timeout(15000) });
  const result = await fetch(api + "/api/ingest", {
    method: "POST", headers: { "content-type": "application/json", "x-capsule-signature": bundle.signature },
    body: JSON.stringify(bundle), redirect: "error",
  });
  if (!result.ok) throw new Error(`Fixture ingest failed: ${await result.text()}`);
  const deadline = Date.now() + 15000;
  while (true) {
    const [record] = await backend.list();
    if (record?.status === "captured") break;
    if (Date.now() >= deadline || ["failed", "not-reproduced"].includes(record?.status))
      throw new Error(`Demo failed to capture Umami: ${record?.timeline.at(-1)?.detail ?? "timeout"}`);
    await delay(100);
  }
  ui.listen(port, host);
  await once(ui, "listening");
  const cli = JSON.stringify(resolve("packages/mcp/dist/cli.js"));
  console.log(`
Umami #4739 · ${bundle.id} · fake mode, all timings are simulated
Console  http://${host}:${ui.address().port}

Optional MCP setup (choose one in another terminal)
claude mcp add bugfork-demo -e BUGFORK_API=${api} -e BUGFORK_TOKEN=${token} -- node ${cli}
codex mcp add bugfork-demo --env BUGFORK_API=${api} --env BUGFORK_TOKEN=${token} -- node ${cli}

Press Ctrl+C to stop and discard the demo.
`);
}

try {
  await Promise.race([start(), exited]);
  const [code] = await exited;
  if (code) console.error("Service stopped. If its port is busy, try BUGFORK_PORT=8788 npm run demo.");
  process.exitCode = code ?? 0;
} catch (error) {
  if (error.code !== "EADDRINUSE") throw error;
  console.error(`Console port ${port} is busy. Try PORT=4311 npm run demo.`);
  process.exitCode = 1;
} finally {
  ui.close();
  ui.closeAllConnections();
  stop();
  await exited;
  await rm(dir, { recursive: true, force: true });
}
