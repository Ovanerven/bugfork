import { afterEach, describe, expect, it } from "vitest";
import { expectNoEgress, fixture, harness, type Harness } from "./harness.ts";

let h: Harness;
afterEach(async () => h.close());

describe("HTTP API", () => {
  it("needs the bearer token for everything but ingest", async () => {
    h = await harness();
    for (const [method, path] of [["GET", "/api/capsules"], ["GET", "/api/audit"], ["POST", "/api/forks/x/reset"], ["DELETE", "/api/forks/x"]] as const) {
      expect((await h.api(method, path, undefined, { authorization: "Bearer wrong" })).status).toBe(401);
    }
  });

  it("allows the console's origin only", async () => {
    h = await harness();
    const preflight = await fetch(`${h.url}/api/capsules`, { method: "OPTIONS", headers: { origin: "http://localhost:5173" } });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");
    expect(preflight.headers.get("access-control-allow-headers")).toContain("authorization");
    const other = await h.api("GET", "/api/capsules", undefined, { origin: "http://evil.example" });
    expect(other.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("serves every route from ingest to delete, and audits each call", async () => {
    let fixed = false;
    h = await harness({
      app: {
        request: (r) => (r.role === "trigger" && fixed ? { status: 200, body: '{"total":850}' } : undefined),
        command: (exec) => (exec.command[0] === "sh" ? { output: "diff --git a/src/billing.ts b/src/billing.ts\n" } : { output: "out", errors: "err", code: 3 }),
      },
    });
    const record = await h.captured();

    expect((await h.api("GET", "/api/capsules")).body.map((c: any) => c.id)).toEqual([record.id]);
    expect((await h.api("GET", `/api/capsules/${record.id}`)).body.pointId).toBe(record.pointId);
    expect((await h.api("GET", "/api/capsules/cap_none")).status).toBe(404);
    expect((await h.api("POST", `/api/capsules/${record.id}/forks`, { purpose: "robot", by: "x" })).status).toBe(400);

    const made = await h.api("POST", `/api/capsules/${record.id}/forks`, { purpose: "agent", by: "claude" });
    expect(made.status).toBe(200);
    expect(Object.keys(made.body)).toEqual(["machineId"]);
    const fork = made.body.machineId as string;
    expect(h.service.show(record.id).forks).toMatchObject([{ machineId: fork, by: "claude", purpose: "agent" }]);
    expect(h.machines()).toEqual([fork]);

    expect((await h.api("POST", `/api/forks/${fork}/exec`, { argv: ["ls"], timeoutSec: 5 })).body).toEqual({ code: 3, stdout: "out", stderr: "err" });
    expect((await h.api("POST", `/api/forks/${fork}/exec`, { argv: "ls" })).status).toBe(400);
    expect((await h.api("POST", "/api/forks/mch_other/exec", { argv: ["ls"] })).status).toBe(404);

    expect((await h.api("PUT", `/api/forks/${fork}/files`, { path: "/app/note.txt", content: "hi" })).body).toEqual({ ok: true });
    expect((await h.api("GET", `/api/forks/${fork}/files?path=note.txt`)).body).toEqual({ content: "hi" });
    expect((await h.api("GET", `/api/forks/${fork}/files?path=/app/none`)).status).toBe(404);
    expect((await h.api("GET", `/api/forks/${fork}/files`)).status).toBe(400);

    const before = h.seen.length;
    expect((await h.api("POST", `/api/forks/${fork}/replay`)).body).toEqual({
      status: 500, fingerprint: fixture().error.fingerprint, reproduced: true, body: { error: "InvoiceTotalNegativeError" },
    });
    // Only the trigger is sent again.
    expect(h.seen.slice(before).map((s) => s.request.role)).toEqual(["trigger"]);
    fixed = true;
    expect((await h.api("POST", `/api/forks/${fork}/replay`)).body).toEqual({ status: 200, reproduced: false, body: { total: 850 } });

    expect((await h.api("GET", `/api/forks/${fork}/diff`)).body.patch).toContain("diff --git");

    const disks = h.disks();
    const reset = (await h.api("POST", `/api/forks/${fork}/reset`)).body;
    expect(reset.machineId).not.toBe(fork);
    expect(reset.ms).toBeGreaterThanOrEqual(0);
    await h.service.drain();
    expect(h.machines()).toEqual([reset.machineId]);
    expect(h.disks()).toBe(disks);
    expect(h.service.show(record.id).forks.map((f) => [f.machineId, f.by, f.purpose])).toEqual([[reset.machineId, "claude", "agent"]]);
    expect(h.service.show(record.id).timeline.slice(-2).map((s) => s.step)).toEqual(["fork", "reset"]);
    expect((await h.api("POST", `/api/forks/${fork}/exec`, { argv: ["ls"] })).status).toBe(404);

    expect((await h.api("DELETE", `/api/forks/${reset.machineId}`)).body).toEqual({ ok: true });
    expect(h.machines()).toEqual([]);
    expect(h.disks()).toBe(1);
    expect(h.service.show(record.id).forks).toEqual([]);
    expectNoEgress(h, 3);

    const audit = (await h.api("GET", "/api/audit", undefined, { "x-capsule-actor": "oliver" })).body as any[];
    const actions = new Set(audit.map((a) => a.action));
    for (const action of ["ingest", "reproduce", "fork", "open", "exec", "write", "reset", "purge"]) expect(actions).toContain(action);
    expect(audit.some((a) => a.detail === "audit" || a.detail === "list")).toBe(false); // polled reads are not audited
  });

  it("answers what the cluster refused", async () => {
    h = await harness({
      wrap: (vm) => Object.assign(vm, { fork: async () => Promise.reject(Object.assign(new Error("no room"), { failure: { class: "exhausted" } })) }),
    });
    const record = await h.captured();
    const answer = await h.api("POST", `/api/capsules/${record.id}/forks`, { purpose: "human", by: "me" });
    expect(answer).toMatchObject({ status: 502, body: { error: "no room" } });
  });
});
