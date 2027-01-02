import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { billingSource } from "../src/demo.js";
import { FakeBackend, HttpBackend } from "../src/backend.js";
import { createServer } from "../src/server.js";
import { summary } from "../src/summary.js";

afterEach(() => vi.unstubAllGlobals());

async function setup() {
  const backend = new FakeBackend();
  const server = createServer(backend, "test-agent");
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  const [{ id }] = await backend.list();
  async function call(tool: string, args: Record<string, unknown> = {}, error = false) {
    const response = await client.callTool({ name: "capsule_" + tool, arguments: tool === "list" ? {} : { id, ...args } });
    expect(!!response.isError).toBe(error);
    return (response.content as { text: string }[])[0]!.text;
  }
  return { client, backend, id, call };
}

const path = "/app/src/billing.js";

it("exposes the loop, shows a summary, repairs a fork, returns its diff and closes", async () => {
  const { client, backend, id, call } = await setup();
  const tools = (await client.listTools()).tools;
  expect(tools).toHaveLength(12);
  expect(JSON.parse(await call("list"))[0]).toMatchObject({ id, status: "captured" });
  const show = JSON.parse(await call("show"));
  expect(show.timeline.map((s: { step: string }) => s.step)).toContain("verify");
  expect(show.redaction.dropped).toContain("trigger.headers.cookie");
  expect(JSON.stringify(show)).not.toContain("example.com");
  expect(await call("diff", {}, true)).toContain("capsule_fork");
  const first = await call("fork");
  expect(JSON.parse(first).network).toMatch(/^none/);
  expect(await call("fork")).toBe(first);
  // Another session's fork is not part of the failure.
  expect(JSON.parse(await call("show")).timeline).toEqual(show.timeline);
  expect((await backend.show(id)).forks).toHaveLength(1);
  expect(JSON.parse(await call("replay"))).toMatchObject({ status: 500, reproduced: true, fingerprint: show.error.fingerprint });
  expect(JSON.parse(await call("exec", { argv: ["curl", "example.com"] })).code).not.toBe(0);
  const original = await call("read", { path });
  const content = original.replace("tenant.plan = plan;", "tenant.plan = plan;\n  priceCache.delete(tenant.id);")
    .replace("factor = 100", "factor = 10 ** exponents[tenant.currency]");
  await call("write", { path, content });
  // The running process still has the old code.
  expect(JSON.parse(await call("replay"))).toMatchObject({ status: 500, reproduced: true });
  expect(JSON.parse(await call("verify"))).toMatchObject({ passed: true, reproduced: false, status: 200 });
  expect(JSON.parse(await call("replay"))).toMatchObject({ status: 200, reproduced: false });
  expect(await call("diff")).toContain("+  priceCache.delete(tenant.id);");
  expect(await backend.audit()).toContainEqual(expect.objectContaining({ action: "write", actor: "test-agent" }));
  await call("close");
  expect((await backend.show(id)).forks).toEqual([]);
  expect(await call("diff", {}, true)).toContain("capsule_fork");
  await client.close();
});

it("routes a queued read to the replacement machine and preserves a human fork", async () => {
  const { client, backend, id, call } = await setup();
  const old = JSON.parse(await call("fork"));
  const human = await backend.fork(id, "human", "developer");
  await backend.write(human.machineId, path, "human");
  const original = await call("read", { path });
  await call("write", { path, content: "broken" });
  const [reset, file] = await Promise.all([call("reset", { keep_changes: false }), call("read", { path })]);
  expect(JSON.parse(reset).machineId).not.toBe(old.machineId);
  expect(JSON.parse(reset).ms).toBeGreaterThan(0);
  expect(file).toBe(original);
  expect(await call("diff")).toBe("(no changes)");
  expect(JSON.parse(await call("replay")).reproduced).toBe(true);
  await expect(backend.read(old.machineId, path)).rejects.toThrow("Unknown fork");
  expect((await backend.read(human.machineId, path)).content).toBe("human");
  await client.close();
});

const repair = (source: string) => source.replace("tenant.plan = plan;", "tenant.plan = plan;\n  priceCache.delete(tenant.id);")
  .replace("factor = 100", "factor = 10 ** exponents[tenant.currency]");

it("verify fails an incomplete fix and passes a full one", async () => {
  const { client, call } = await setup();
  await call("fork");
  const original = await call("read", { path });
  await call("write", { path, content: original.replace("factor = 100", "factor = 1") });
  const failed = JSON.parse(await call("verify"));
  expect(failed).toMatchObject({ passed: false, reproduced: true, status: 500 });
  expect(failed.steps.map((s: { step: string }) => s.step)).toEqual(["restart", "health", "seed", "trail", "trail", "trigger"]);
  await call("write", { path, content: repair(original) });
  expect(JSON.parse(await call("verify")).passed).toBe(true);
  await client.close();
});

it("carries the diff over a reset by default, and applies a saved patch after a clean one", async () => {
  const { client, backend, call } = await setup();
  const old = JSON.parse(await call("fork"));
  const original = await call("read", { path });
  await call("write", { path, content: repair(original) });
  const carried = JSON.parse(await call("reset"));
  expect(carried).toMatchObject({ kept_changes: true });
  expect(carried.machineId).not.toBe(old.machineId);
  expect(await call("read", { path })).toBe(repair(original));
  // Fresh process from the point: the failure shows until verify restarts it on the carried code.
  expect(JSON.parse(await call("replay")).reproduced).toBe(true);
  expect(JSON.parse(await call("verify")).passed).toBe(true);
  const patch = await call("diff");

  expect(JSON.parse(await call("reset", { keep_changes: false }))).toMatchObject({ kept_changes: false });
  expect(await call("read", { path })).toBe(original);
  expect(JSON.parse(await call("apply", { patch }))).toEqual({ ok: true });
  expect(await call("read", { path })).toBe(repair(original));
  expect(await call("apply", { patch: "not a patch" }, true)).toContain("does not apply");

  vi.spyOn(backend, "apply").mockRejectedValueOnce(new Error("conflict"));
  const lost = await call("reset", {}, true);
  expect(lost).toContain("Reset done");
  expect(lost).toContain("priceCache.delete");
  expect(await call("read", { path })).toBe(original);

  await call("write", { path, content: "x" });
  const reset = vi.spyOn(backend, "reset");
  vi.spyOn(backend, "diff").mockRejectedValueOnce(new Error("gone"));
  expect(await call("reset", {}, true)).toContain("keep_changes:false");
  expect(reset).not.toHaveBeenCalled();
  await client.close();
});

it("keeps the existing fork mapping if a reset fails", async () => {
  const { client, backend, call } = await setup();
  await call("fork");
  vi.spyOn(backend, "reset").mockRejectedValueOnce(new Error("unavailable"));
  expect(await call("reset", {}, true)).toContain("unavailable");
  expect(await call("read", { path })).toContain("preview");
  await client.close();
});

it("adapts the HTTP routes, escaping ids and file paths, with a bearer header and empty DELETE", async () => {
  const request = vi.fn(async (_url: string, init: RequestInit) =>
    init.method === "DELETE" ? new Response(null, { status: 204 }) : Response.json({}));
  vi.stubGlobal("fetch", request);
  const api = new HttpBackend("https://example.com/prefix/", "test-token");
  await api.list();
  await api.show("cap_1");
  await api.fork("cap_1", "agent", "mcp");
  await api.exec("m", ["pwd"], 5);
  await api.read("m", "/app/a?b&c");
  await api.write("m", path, "test");
  await api.replay("m");
  await api.reset("m");
  await api.diff("m");
  await api.close("m");
  await api.audit();
  await api.verify("m");
  await api.apply("m", "patch");
  expect(request.mock.calls.map(([url, init]) => {
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer test-token");
    return [init.method, url.replace("https://example.com/prefix/api/", ""), init.body && JSON.parse(String(init.body))];
  })).toEqual([
    ["GET", "capsules", undefined], ["GET", "capsules/cap_1", undefined],
    ["POST", "capsules/cap_1/forks", { purpose: "agent", by: "mcp" }],
    ["POST", "forks/m/exec", { argv: ["pwd"], timeoutSec: 5 }],
    ["GET", "forks/m/files?path=%2Fapp%2Fa%3Fb%26c", undefined],
    ["PUT", "forks/m/files", { path, content: "test" }],
    ["POST", "forks/m/replay", undefined], ["POST", "forks/m/reset", undefined],
    ["GET", "forks/m/diff", undefined], ["DELETE", "forks/m", undefined], ["GET", "audit", undefined],
    ["POST", "forks/m/verify", undefined], ["POST", "forks/m/apply", { patch: "patch" }],
  ]);
  request.mockResolvedValueOnce(Response.json({ error: "expired" }, { status: 410 }));
  await expect(api.show("a/b")).rejects.toThrow("410: expired");
  expect(request.mock.calls.at(-1)?.[0]).toContain("a%2Fb");
});

it("says what the bug needs, in the list and first in show", async () => {
  const { client, call } = await setup();
  expect(JSON.parse(await call("list"))[0]).toMatchObject({ occurrences: 3, verdict: "history" });
  const show = JSON.parse(await call("show"));
  expect(show.summary).toBe("Fails only after the 2 earlier requests (HTTP 500); without them it works (HTTP 200): " +
    "look at the state they leave behind. The developer's environment gives the same error (HTTP 500).");
  expect(show).toMatchObject({ needs: { verdict: "history" }, occurrences: { count: 3 }, matched: { cpus: 2 },
    environment: { machine: { cpus: 2, memoryMiB: 4096 } } });
  expect(client.getInstructions()).toContain("bugfork pr <id>");
  const tools = (await client.listTools()).tools;
  expect(tools.find(t => t.name === "capsule_close")!.description).toContain("verified diff in the fork is gone");
  expect(tools.map(t => t.name).filter(n => /pr$|pull/.test(n))).toEqual([]);
  await client.close();
});

it("leaves out what a record does not have", async () => {
  const { client, backend, id, call } = await setup();
  const record = await backend.show(id);
  delete record.needs;
  delete record.occurrences;
  vi.spyOn(backend, "show").mockResolvedValue(record);
  vi.spyOn(backend, "list").mockResolvedValue([record]);
  expect(JSON.parse(await call("show"))).not.toHaveProperty("summary");
  const [listed] = JSON.parse(await call("list"));
  expect(listed).not.toHaveProperty("verdict");
  expect(listed).not.toHaveProperty("occurrences");
  await client.close();
});

it("states each verdict only as far as the controls show", async () => {
  const record = await new FakeBackend().list().then(all => all[0]!);
  const run = (verdict: "environment" | "history" | "not-isolated", controls: [string, boolean, number][]) => summary({
    ...record, needs: { verdict, controls: controls.map(([name, reproduced, status]) =>
      ({ name: name as "no-history", reproduced, status, ms: 1 })) },
  });
  expect(run("environment", [["dev-environment", false, 200]]))
    .toBe("Fails in production's environment (HTTP 500), works in the developer's (HTTP 200): look at the environment, not only the code.");
  const other = run("environment", [["dev-environment", false, 404]]);
  expect(other).toContain("different result (HTTP 404)");
  expect(other).not.toContain("works");
  expect(run("environment", [])).toBe("Fails in production's environment (HTTP 500).");
  expect(run("history", [])).toBe("Fails after the 2 earlier requests (HTTP 500).");
  expect(run("history", [["no-history", false, 422]])).toContain("the result is different (HTTP 422)");
  expect(run("not-isolated", [["dev-environment", true, 500], ["no-history", true, 500]])).toContain("every control run");
  expect(run("not-isolated", [])).toBe("The cause was not isolated.");
});

it("does not pass a fix that answers 4xx", async () => {
  const { client, backend, call } = await setup();
  await call("fork");
  vi.spyOn(backend as unknown as { answer(): unknown }, "answer").mockReturnValue({ status: 404, reproduced: false, body: {} });
  expect(JSON.parse(await call("verify"))).toMatchObject({ passed: false, status: 404 });
  await client.close();
});

it("shows the other affected values, and not a list of hundreds", async () => {
  const { backend, id, call } = await setup();
  const affected = Array.from({ length: 448 }, (_, n) => `Zone/${n}`);
  const record = await backend.show(id);
  const one = { fields: ["query.zone"], kind: "time zone" as const, reported: "Zone/0", known: 448, tested: 448, affected, otherError: 0, failInBoth: 0, unstable: 0, summary: "all fail", ms: 1 };
  vi.spyOn(backend, "show").mockResolvedValue({ ...record, neighbours: [one] });
  const [shown] = JSON.parse(await call("show")).neighbours;
  expect(shown.affected).toHaveLength(51);
  expect(shown.affected.at(-1)).toBe("and 398 more");
  await call("fork");
  const verified = await backend.verify((await backend.list())[0]!.forks[0]!.machineId);
  vi.spyOn(backend, "verify").mockResolvedValue({ ...verified, neighbours: [{ fields: one.fields, kind: one.kind, affected: 448, tested: 448, stillFail: affected.slice(0, 3) }] });
  expect(JSON.parse(await call("verify")).neighbours[0].stillFail).toEqual(["Zone/0", "Zone/1", "Zone/2"]);
});

it("shows the only capsule without an id, lists them when there are more, and loads the two main tools at once", async () => {
  const { client, backend, id } = await setup();
  const show = async () => JSON.parse(((await client.callTool({ name: "capsule_show", arguments: {} })).content as { text: string }[])[0]!.text);
  expect((await show()).id).toBe(id);
  const [one] = await backend.list();
  vi.spyOn(backend, "list").mockResolvedValue([one!, { ...one!, id: "cap_other" }]);
  expect((await show()).capsules.map((c: { id: string }) => c.id)).toEqual([id, "cap_other"]);
  const loaded = (await client.listTools()).tools.filter((t) => t._meta?.["anthropic/alwaysLoad"]).map((t) => t.name);
  expect(loaded).toEqual(["capsule_show", "capsule_verify"]);
  await client.close();
});

it("makes the fork by itself at the first use", async () => {
  const { client, backend, id, call } = await setup();
  expect(JSON.parse(await call("replay")).reproduced).toBe(true);
  await call("read", { path });
  expect((await backend.show(id)).forks).toHaveLength(1);
  await client.close();
});

it("checks the changes in a project on this computer in one call, and leaves that project as it was", async () => {
  const { client, backend, id, call } = await setup();
  const checkout = mkdtempSync(join(tmpdir(), "bugfork-checkout-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", checkout, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" });
  const file = join(checkout, "src/billing.js");
  try {
    mkdirSync(join(checkout, "src"));
    writeFileSync(file, billingSource);
    writeFileSync(join(checkout, "other.txt"), "one\n");
    git("init", "-q");
    git("add", ".");
    git("commit", "-qm", "start");
    expect(await call("verify", { checkout }, true)).toContain("No uncommitted changes");
    expect((await backend.show(id)).forks).toHaveLength(0);

    writeFileSync(file, billingSource.replace("factor = 100", "factor = 1"));
    expect(JSON.parse(await call("verify", { checkout }))).toMatchObject({ passed: false, files: ["src/billing.js"] });

    // A second try starts from a clean fork. New files go along, secrets stay here.
    writeFileSync(file, repair(billingSource));
    writeFileSync(join(checkout, "src/new test.js"), "export {};\n");
    writeFileSync(join(checkout, ".env.local"), "KEY=private\n");
    git("add", "src/billing.js");
    const before = git("status", "--porcelain");
    expect(JSON.parse(await call("verify", { checkout }))).toMatchObject({ passed: true, files: ["src/billing.js", "src/new test.js"] });
    expect(git("status", "--porcelain")).toBe(before);
    expect(readFileSync(file, "utf8")).toBe(repair(billingSource));
    const patch = await call("diff");
    expect(patch).toContain("priceCache.delete");
    expect(patch).not.toContain("private");

    // Another version of the code: say so, and do not verify something else.
    vi.spyOn(backend, "apply").mockRejectedValueOnce(new Error("conflict"));
    const verify = vi.spyOn(backend, "verify");
    expect(await call("verify", { checkout }, true)).toContain("do not apply");
    expect(verify).not.toHaveBeenCalled();
    expect(await call("verify", { checkout: "src" }, true)).toContain("absolute path");
    expect(await call("verify", { checkout: tmpdir() }, true)).toContain("Not a git repository");
  } finally { rmSync(checkout, { recursive: true, force: true }); }
  await client.close();
});

it("leaves out the middle of a very long error message, and keeps the reason at its end", async () => {
  const { client, backend, call } = await setup();
  const [record] = await backend.list();
  record!.bundle.error.message = "insert into members " + "x".repeat(43_000) + " - too many SQL variables";
  record!.bundle.error.stack = `Error: ${record!.bundle.error.message}\n    at insert (src/members.js:1:1)`;
  vi.spyOn(backend, "show").mockResolvedValue(record!);
  const shown = await call("show");
  expect(JSON.parse(shown).error.message).toMatch(/^insert into members x+\n\[\d+ characters left out\]\nx+ - too many SQL variables$/);
  expect(shown.length).toBeLessThan(20_000);
  await client.close();
});
