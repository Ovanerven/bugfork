import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fixture, harness, signed, type Harness } from "./harness.ts";

let h: Harness;
afterEach(async () => h.close());

const other = () => signed((b) => {
  b.id = "cap_01JGOTHER000000000000000AA";
  b.subjects = ["someone-else"];
  b.app.commit = "e4f5a6b"; // Another commit is another bug: the same one would only be counted.
});
const file = (id: string) => join(h.dir, "capsules", `${id}.json`);
const DAY = 86_400_000;

describe("purge", () => {
  it("erases every capsule about a subject, with its forks and point", async () => {
    h = await harness();
    const mine = await h.captured();
    const theirs = await h.captured(other());
    const fork = await h.service.fork(mine.id, "agent", "claude");
    const kept = await h.service.fork(theirs.id, "human", "me");

    expect(await h.service.purge(fixture().subjects[0]!)).toEqual({ purged: [mine.id], failed: [] });
    expect(existsSync(file(mine.id))).toBe(false);
    expect(h.machines()).toEqual([kept.machineId]);
    expect(h.points()).toEqual([theirs.pointId]);
    expect(h.disks()).toBe(2);
    expect(h.service.list().map((r) => r.id)).toEqual([theirs.id]);
    expect((await h.api("POST", `/api/forks/${fork.machineId}/replay`)).status).toBe(404);
    expect(h.service.store.readAudit().at(-1)).toMatchObject({ action: "purge", capsuleId: mine.id });
  });

  it("does nothing for an unknown subject", async () => {
    h = await harness();
    await h.captured();
    expect(await h.service.purge("nobody")).toEqual({ purged: [], failed: [] });
    expect(h.points()).toHaveLength(1);
  });

  it("leaves nothing behind when it meets a running pipeline", async () => {
    h = await harness();
    await h.ingest();
    await h.service.purge(fixture().subjects[0]!);
    await h.service.drain();
    expect(existsSync(file(fixture().id))).toBe(false);
    expect([h.machines(), h.points(), h.disks()]).toEqual([[], [], 0]);
  });

  it("erases the data at once and can be run again when the cluster refuses a removal", async () => {
    let refuse = true;
    h = await harness({
      wrap: (vm) => {
        const real = vm.removePoint.bind(vm);
        vm.removePoint = async (id) => (refuse ? Promise.reject(new Error("unavailable")) : real(id));
        return vm;
      },
    });
    const record = await h.captured();
    const first = await h.service.purge(fixture().subjects[0]!);
    expect(first.failed).toMatchObject([{ id: record.id }]);
    expect(h.service.show(record.id).bundle.state.tables).toEqual({});
    refuse = false;
    expect(await h.service.purge(fixture().subjects[0]!)).toEqual({ purged: [record.id], failed: [] });
    expect(h.points()).toEqual([]);
  });
});

describe("TTL", () => {
  it("expires a capsule: forks, point and bundle go", async () => {
    h = await harness({ env: { BUGFORK_TTL_DAYS: "2" } });
    const record = await h.captured();
    const fork = await h.service.fork(record.id, "agent", "claude");

    expect(await h.service.sweep(Date.now() + DAY)).toEqual({ expired: [], failed: [] });
    expect(h.machines()).toEqual([fork.machineId]);

    expect(await h.service.sweep(Date.now() + 3 * DAY)).toEqual({ expired: [record.id], failed: [] });
    expect([h.machines(), h.points(), h.disks()]).toEqual([[], [], 0]);
    const after = h.service.show(record.id);
    expect(after).toMatchObject({ status: "expired", forks: [] });
    expect(after.pointId).toBeUndefined();
    expect(after.bundle).toMatchObject({ state: { tables: {} }, trail: [], subjects: [], signature: "" });
    expect(JSON.stringify(after)).not.toContain("Kobe");
    expect((await h.api("POST", `/api/capsules/${record.id}/forks`, { purpose: "agent", by: "x" })).status).toBe(410);
    expect(await h.service.sweep(Date.now() + 4 * DAY)).toEqual({ expired: [], failed: [] });
  });

  it("forks nothing from a capsule that is past its TTL and not yet swept", async () => {
    h = await harness();
    const record = await h.captured();
    h.service.store.update(record.id, (s) => (s.record.expiresAt = new Date(Date.now() - 1000).toISOString()));
    expect((await h.api("POST", `/api/capsules/${record.id}/forks`, { purpose: "agent", by: "x" })).status).toBe(410);
  });
});
