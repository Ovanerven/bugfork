import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chooseFork, remoteSource } from "../src/pull-request.ts";
import { fixture, harness, TOKEN, type Harness, type Options } from "./harness.ts";

let h: Harness;
const closers: (() => void)[] = [];
afterEach(async () => {
  await h.close();
  closers.splice(0).forEach((close) => close());
  vi.restoreAllMocks();
});

/** A fork whose disk holds `diff`, and whose app is fixed while `fixed`. */
async function forked() {
  const fork = { diff: "diff --git a/src/billing.ts b/src/billing.ts\n+fixed\n", fixed: true, onTrigger: () => {} };
  h = await harness({
    app: {
      request: (r) => {
        if (r.role !== "trigger" || !fork.fixed) return undefined;
        fork.onTrigger();
        return { status: 200, body: "{}" };
      },
      command: (exec) => (exec.command[2]?.includes(" diff HEAD ") ? { output: fork.diff, code: 0 } : { code: 0 }),
    },
  });
  fork.fixed = false;
  const record = await h.captured();
  fork.fixed = true;
  const { machineId } = await h.service.fork(record.id, "agent", "claude");
  const get = () => h.api("GET", `/api/forks/${machineId}/verified-diff`);
  const stored = () => JSON.parse(readFileSync(join(h.dir, "capsules", `${record.id}.json`), "utf8")).internal.verified;
  return { fork, record, machineId, get, stored };
}

describe("verified diff", () => {
  it("answers the diff that passed, and 409 before that or once the fork changed", async () => {
    const { fork, record, machineId, get, stored } = await forked();
    expect((await get()).status).toBe(409);
    expect((await h.service.verify(machineId)).passed).toBe(true);
    const good = await get();
    expect(good.body).toMatchObject({ machineId, patch: fork.diff, status: 200 });
    expect(Date.parse(good.body.verifiedAt)).toBeGreaterThan(0);
    expect(h.service.store.readAudit().at(-1)).toMatchObject({ action: "exec", detail: `${machineId} verified-diff` });
    // The hash is not part of any record.
    expect(JSON.stringify((await h.api("GET", `/api/capsules/${record.id}`)).body)).not.toContain(stored()[machineId].sha256);
    expect((await chooseFork(remoteSource(h.url, TOKEN, "me"), h.service.show(record.id))).patch).toBe(fork.diff);

    fork.diff += "+more\n";
    const changed = await get();
    expect(changed.status).toBe(409);
    expect(changed.body.error).toContain("changed after verify passed");
    await expect(chooseFork(remoteSource(h.url, TOKEN, "me"), h.service.show(record.id))).rejects.toThrow("changed after verify passed");
  });

  it("holds what was committed in the fork, staged, edited and added, using real git", async () => {
    const app = mkdtempSync(join(tmpdir(), "bugfork-app-"));
    closers.push(() => rmSync(app, { recursive: true, force: true }));
    const git = (...args: string[]) => execFileSync("git", ["-C", app, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" });
    const put = (name: string, text: string) => writeFileSync(join(app, name), text);
    git("init", "-q");
    for (const name of ["committed", "staged", "edited"]) put(name, "old\n");
    git("add", ".");
    git("commit", "-qm", "image");
    h = await harness({
      app: {
        command: ({ command }) => {
          if (!command[2]?.startsWith("git ")) return { code: 0 };
          const ran = spawnSync("sh", ["-c", command[2].replaceAll("/app", app)], { encoding: "utf8" });
          return { output: ran.stdout, code: ran.status ?? 1 };
        },
      },
    });
    const record = await h.captured();
    const { machineId } = await h.service.fork(record.id, "agent", "claude");
    put("committed", "new\n");
    git("commit", "-qam", "agent");
    put("staged", "new\n");
    git("add", "staged");
    put("edited", "new\n");
    put("added", "new\n");
    const { patch } = await h.service.diff(machineId);
    expect([...patch.matchAll(/^diff --git a\/(\S+)/gm)].map((m) => m[1])).toEqual(["added", "committed", "edited", "staged"]);
  });

  it("keeps the status the caller told verify to expect", async () => {
    const { machineId, get } = await forked();
    expect((await h.service.verify(machineId, "me", 200)).passed).toBe(true);
    expect((await get()).body).toMatchObject({ status: 200, expectStatus: 200 });
  });

  it("forgets a pass when a later verify fails", async () => {
    const { fork, machineId, get, stored } = await forked();
    await h.service.verify(machineId);
    fork.fixed = false;
    expect((await h.service.verify(machineId)).passed).toBe(false);
    expect((await get()).status).toBe(409);
    expect(stored()).toEqual({});
  });

  it("records nothing for an empty diff or one that changed during the run", async () => {
    const { fork, machineId, get } = await forked();
    fork.onTrigger = () => void (fork.diff += "+meanwhile\n");
    expect((await h.service.verify(machineId)).passed).toBe(true);
    expect((await get()).status).toBe(409);
    fork.onTrigger = () => {};
    fork.diff = "";
    expect((await h.service.verify(machineId)).passed).toBe(true);
    expect((await get()).status).toBe(409);
  });

  it("forgets it with the fork, on expiry and on purge", async () => {
    const { record, machineId, stored } = await forked();
    await h.service.verify(machineId);
    const next = await h.service.reset(machineId);
    expect(stored()).toEqual({});
    await h.service.verify(next.machineId);
    await h.service.remove(next.machineId);
    expect(stored()).toEqual({});
    const last = await h.service.fork(record.id, "agent", "claude");
    await h.service.verify(last.machineId);
    await h.service.sweep(Date.now() + 8 * 86_400_000);
    expect(stored()).toBeUndefined();
    expect((await h.api("GET", `/api/forks/${last.machineId}/verified-diff`)).status).toBe(404);
  });
});

describe("webhook from the pipeline", () => {
  async function hooked(status: number, options: Options = {}) {
    const got: any[] = [];
    const server = createServer(async (request, response) => {
      let body = "";
      for await (const chunk of request) body += chunk;
      got.push(JSON.parse(body));
      response.writeHead(status).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    closers.push(() => (server.closeAllConnections(), server.close()));
    h = await harness({ ...options, env: { BUGFORK_WEBHOOK_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/x` } });
    return got;
  }

  it("is sent once for a captured capsule, and drain waits for it", async () => {
    const got = await hooked(200);
    await h.captured();
    expect(got).toHaveLength(1);
    expect(got[0].metadata.event_payload).toMatchObject({ id: fixture().id, app: "ledgerly" });
    await h.ingest();
    await h.service.drain();
    expect(got).toHaveLength(1);
  });

  it("changes nothing when it fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const got = await hooked(400);
    expect((await h.captured()).status).toBe("captured");
    expect(got).toHaveLength(1);
    expect(log).toHaveBeenCalledWith(`capsule ${fixture().id}: webhook not delivered (HTTP 400)`);
  });

  it("is not sent when the error was not reproduced", async () => {
    const got = await hooked(200, { app: { request: (r) => (r.role === "trigger" ? { status: 200 } : undefined) } });
    await h.ingest();
    await h.service.drain();
    expect(h.service.show(fixture().id).status).toBe("not-reproduced");
    expect(got).toEqual([]);
  });
});
