import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { expect, it, vi } from "vitest";
import { FakeBackend } from "../../../packages/mcp/src/backend.js";
import { consoleServer } from "../src/server.js";

it("serves the console, refreshes the snapshot and exposes no write proxy", async () => {
  const backend = new FakeBackend({ seedFork: true });
  const server = consoleServer(backend, true).listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  try {
    expect(await (await fetch(url)).text()).toContain("Repro Capsule");
    expect((await fetch(url + "/style.css")).status).toBe(200);
    const data = await (await fetch(url + "/data")).json();
    expect(data.demo).toBe(true);
    const record = data.capsules[0];
    expect(record.bundle.error.name).toBe("InvoiceTotalNegativeError");
    expect(record.bundle.state.tables.tenants[0]).toMatchObject({ name: "Kobe Coffee", currency: "JPY" });
    const newFork = await backend.reset(record.forks[0].machineId);
    const updated = await (await fetch(url + "/data")).json();
    expect(updated.capsules[0].forks[0].machineId).toBe(newFork.machineId);
    expect(updated.audit.at(-1).action).toBe("reset");
    expect((await fetch(url + "/api/audit")).status).toBe(404);
    expect((await fetch(url + "/data", { method: "POST" })).status).toBe(405);
    vi.spyOn(backend, "list").mockRejectedValueOnce(new Error("upstream failure"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await fetch(url + "/data");
    log.mockRestore();
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain("upstream failure");
  } finally { server.close(); }
});
