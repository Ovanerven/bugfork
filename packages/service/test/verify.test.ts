import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FakeExec } from "virtax/testing";
import { fixture, harness, type Harness, type Options } from "./harness.ts";

let h: Harness;
afterEach(async () => h.close());

/** An app whose fix takes effect only when it is restarted, as a real process does. */
function patchable() {
  const app = { onDisk: false, running: false, restartCode: 0, commands: [] as FakeExec[] };
  const options: Options = {
    app: {
      request: (r) => (r.role === "trigger" && app.running ? { status: 200, body: '{"total":850}' } : undefined),
      command(exec) {
        // Taking the point and verify also ask git.
        if (exec.command[2]?.startsWith("git ")) return { code: 0 };
        app.commands.push(exec);
        if (exec.command[0] === "sh") {
          if (app.restartCode === 0) app.running = app.onDisk;
          return { code: app.restartCode, errors: app.restartCode ? "app did not come back" : "" };
        }
        if (exec.command[0] === "git") {
          if (!Buffer.from(exec.input).toString().includes("+fixed")) return { code: 1, errors: "error: patch does not apply" };
          app.onDisk = true;
        }
        return { code: 0 };
      },
    },
  };
  return { app, options };
}

async function forked(options: Options) {
  h = await harness(options);
  const record = await h.captured();
  const { machineId } = await h.service.fork(record.id, "agent", "claude");
  return { record, machineId };
}

const token = () => JSON.parse(readFileSync(join(h.dir, "capsules", `${fixture().id}.json`), "utf8")).internal.replayToken as string | undefined;

describe("verify", () => {
  it("restarts, seeds again, replays trail and trigger, and says whether the fix holds", async () => {
    const { app, options } = patchable();
    const { record, machineId } = await forked(options);
    const from = h.seen.length;

    const before = await h.api("POST", `/api/forks/${machineId}/verify`);
    expect(before.body).toMatchObject({ passed: false, reproduced: true, status: 500, fingerprint: fixture().error.fingerprint });
    expect(before.body.steps.map((s: any) => s.step)).toEqual(["restart", "health", "seed", "trail", "trail", "trigger"]);
    const sent = h.seen.slice(from);
    expect(sent.map((s) => s.request.role)).toEqual(["health", "seed", "trail", "trail", "trigger"]);
    expect(sent.every((s) => s.machine === machineId)).toBe(true);
    // The token the point's app was booted with.
    expect(sent[1]!.request.headers["x-capsule-token"]).toBe(h.seen[1]!.request.headers["x-capsule-token"]);
    expect(app.commands[0]!.command).toEqual(["sh", "-c", "ledgerly-restart"]);

    app.onDisk = true;
    // Replay alone still runs the old process.
    expect((await h.api("POST", `/api/forks/${machineId}/replay`)).body.reproduced).toBe(true);
    const after = await h.api("POST", `/api/forks/${machineId}/verify`);
    expect(after.body).toMatchObject({ passed: true, reproduced: false, status: 200, again: { statuses: [200, 200] } });
    expect(after.body.steps.map((s: any) => s.step).slice(-3)).toEqual(["trigger", "again", "again"]);
    // No restart in between.
    expect(app.commands.filter((c) => c.command[0] === "sh")).toHaveLength(2);
    expect(after.body.ms).toBeGreaterThanOrEqual(0);
    expect(h.service.show(record.id).timeline.at(-1)).toMatchObject({ step: "verify", ok: true });
    expect(h.service.store.readAudit().at(-1)).toMatchObject({ action: "exec", capsuleId: record.id, detail: `verify ${machineId} passed, HTTP 200, stays fixed` });
  });

  /** A fork whose trigger answers these in turn. */
  async function inTurn(...answers: { status: number; same?: true }[]) {
    let on = false;
    const { machineId } = await forked({ app: { request: (r) => {
      const next = r.role === "trigger" && on ? answers.shift() : undefined;
      return next && { status: next.status, headers: { "x-capsule-fingerprint": next.same ? fixture().error.fingerprint : "" } };
    } } });
    on = true;
    return { result: await h.service.verify(machineId), machineId };
  }

  it("does not pass a fix that works once", async () => {
    const { result, machineId } = await inTurn({ status: 200 }, { status: 500, same: true }, { status: 500, same: true });
    expect(result).toMatchObject({ passed: false, reproduced: true, status: 200, again: { statuses: [500, 500], errorOn: 2 } });
    expect(h.service.store.readAudit().at(-1)!.detail).toBe(`verify ${machineId} failed, HTTP 200, comes back on request 2`);
    await expect(h.service.verifiedDiff(machineId, "me")).rejects.toThrow();
  });

  it("passes when the second time is rightly refused", async () => {
    const { result, machineId } = await inTurn({ status: 201 }, { status: 409 }, { status: 409 });
    expect(result).toMatchObject({ passed: true, reproduced: false, status: 201, again: { statuses: [409, 409] } });
    expect(h.service.store.readAudit().at(-1)!.detail).toBe(`verify ${machineId} passed, HTTP 201, then HTTP 409 and 409, not the same error`);
  });

  it("does not pass another 500", async () => {
    let other = false;
    const { machineId } = await forked({ app: { request: (r) => (r.role === "trigger" && other ? { status: 500 } : undefined) } });
    other = true;
    expect(await h.service.verify(machineId)).toMatchObject({ passed: false, reproduced: false, status: 500 });
  });

  /** A fork whose trigger answers what `next` holds, after the capture. */
  async function answering() {
    const next: { status?: number; fingerprint?: string } = {};
    const made = await forked({
      app: {
        request: (r) => (r.role === "trigger" && next.status
          ? { status: next.status, headers: { "x-capsule-fingerprint": next.fingerprint ?? "" } }
          : undefined),
      },
    });
    const verify = (body?: unknown) => h.api("POST", `/api/forks/${made.machineId}/verify`, body);
    const detail = () => h.service.store.readAudit().at(-1)!.detail;
    return { ...made, next, verify, detail };
  }

  it("does not pass a 404, and says what it needs", async () => {
    const { record, machineId, next, verify, detail } = await answering();
    next.status = 404;
    const { body } = await verify();
    expect(body).toMatchObject({ passed: false, reproduced: false, status: 404 });
    expect(body).not.toHaveProperty("expectStatus");
    expect(detail()).toBe(`verify ${machineId} failed, HTTP 404, needs 2xx or 3xx`);
    expect(h.service.show(record.id).timeline.at(-1)).toMatchObject({ ok: false, detail: `fix check in ${machineId}: failed, HTTP 404, needs 2xx or 3xx` });
  });

  it("passes a 302, also with an empty object as the body", async () => {
    const { next, verify } = await answering();
    next.status = 302;
    expect((await verify()).body).toMatchObject({ passed: true, status: 302 });
    expect((await verify({})).body).toMatchObject({ passed: true, status: 302 });
  });

  it("passes only the expected status when one is given, and shows that it was", async () => {
    const { record, machineId, next, verify, detail } = await answering();
    next.status = 409;
    expect((await verify({ expectStatus: 409 })).body).toMatchObject({ passed: true, status: 409, expectStatus: 409 });
    expect(detail()).toBe(`verify ${machineId} passed, HTTP 409 (expected 409), then HTTP 409 and 409, not the same error`);
    expect(h.service.show(record.id).timeline.at(-1)).toMatchObject({ ok: true, detail: `fix check in ${machineId}: passed, HTTP 409 (expected 409), then HTTP 409 and 409, not the same error` });
    for (const status of [200, 500]) {
      next.status = status;
      expect((await verify({ expectStatus: 409 })).body).toMatchObject({ passed: false, status, expectStatus: 409 });
    }
    next.status = 409;
    next.fingerprint = fixture().error.fingerprint;
    expect((await verify({ expectStatus: 409 })).body).toMatchObject({ passed: false, reproduced: true, status: 409 });
    expect(detail()).toBe(`verify ${machineId} failed, HTTP 409 (expected 409), same error`);
  });

  it("answers 400 to a bad expectStatus or body before anything runs", async () => {
    const { verify } = await answering();
    const before = h.seen.length;
    const audited = h.service.store.readAudit().length;
    for (const expectStatus of [199, 500, 409.5, "409", null]) expect((await verify({ expectStatus })).status).toBe(400);
    for (const body of ["nope", "[409]"]) expect((await verify(body)).status).toBe(400);
    expect(h.seen).toHaveLength(before);
    expect(h.service.store.readAudit()).toHaveLength(audited);
  });

  it("says why when the app does not come back", async () => {
    const { app, options } = patchable();
    const { record, machineId } = await forked(options);
    app.restartCode = 1;
    const answer = await h.api("POST", `/api/forks/${machineId}/verify`);
    expect(answer.status).toBe(502);
    expect(answer.body.error).toContain("restart failed: exit 1: app did not come back");
    expect(h.service.show(record.id).timeline.at(-1)).toMatchObject({ step: "verify", ok: false });
  });

  it("uses a configured restart command", async () => {
    const { app, options } = patchable();
    const { machineId } = await forked({ ...options, env: { BUGFORK_RESTART_CMD: "systemctl restart app" } });
    await h.service.verify(machineId);
    expect(app.commands[0]!.command).toEqual(["sh", "-c", "systemctl restart app"]);
  });

  it("never answers the replay token, and forgets it when the capsule expires", async () => {
    const { record } = await forked({});
    const secret = token()!;
    expect(secret).toHaveLength(48);
    for (const path of ["/api/capsules", `/api/capsules/${record.id}`, "/api/audit"]) {
      expect(JSON.stringify((await h.api("GET", path)).body)).not.toContain(secret);
    }
    await h.service.sweep(Date.now() + 8 * 86_400_000);
    expect(token()).toBeUndefined();
  });
});

describe("apply", () => {
  it("applies a patch with git, after which verify passes", async () => {
    const { app, options } = patchable();
    const { machineId } = await forked(options);
    expect((await h.api("POST", `/api/forks/${machineId}/apply`, { patch: "+fixed" })).body).toEqual({ ok: true });
    const git = app.commands.at(-1)!;
    expect(git.command).toEqual(["git", "-c", "safe.directory=/app", "-C", "/app", "apply", "--whitespace=nowarn", "-"]);
    expect(Buffer.from(git.input).toString()).toBe("+fixed\n");
    expect((await h.api("POST", `/api/forks/${machineId}/verify`)).body.passed).toBe(true);
  });

  it("refuses a patch that does not apply, a missing patch and an unknown fork", async () => {
    const { options } = patchable();
    const { machineId } = await forked(options);
    const bad = await h.api("POST", `/api/forks/${machineId}/apply`, { patch: "+other" });
    expect(bad.status).toBe(409);
    expect(bad.body.error).toContain("patch does not apply");
    expect((await h.api("POST", `/api/forks/${machineId}/apply`, {})).status).toBe(400);
    expect((await h.api("POST", "/api/forks/mch_none/apply", { patch: "+fixed" })).status).toBe(404);
    expect((await h.api("POST", "/api/forks/mch_none/verify")).status).toBe(404);
  });
});
