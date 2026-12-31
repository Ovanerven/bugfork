import type { CapsuleRecord } from "@bugfork/contract";
import { expect, it } from "vitest";
import { demoCapsule } from "../../../packages/mcp/src/demo.js";
import { comparison, replayStatus, seen } from "../src/compare.js";

type Needs = NonNullable<CapsuleRecord["needs"]>;
const dev = (reproduced: boolean, status: number) => ({ name: "dev-environment" as const, reproduced, status, ms: 1 });
const none = (reproduced: boolean, status: number) => ({ name: "no-history" as const, reproduced, status, ms: 1 });
const record = (verdict: Needs["verdict"], controls: Needs["controls"]): CapsuleRecord => ({
  ...demoCapsule(), needs: { verdict, controls },
  matched: { image: "app:1", services: ["postgres:17.12-trixie"], cpus: 2, memoryMiB: 4096 },
});
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replaceAll("&#39;", "'").replace(/\s+/g, " ").trim();

it("puts production beside yours for an environment verdict", () => {
  const out = text(comparison(record("environment", [dev(false, 200)])));
  expect(out).toContain("Fails in production's environment. Works in yours.");
  expect(out).toContain("Production's environment Same error HTTP 500 postgres:17.12-trixie 2 CPUs 4 GiB memory");
  expect(out).toContain("Your environment Works HTTP 200");
});

it("does not call an error status working, and leaves out a missing control", () => {
  const other = text(comparison(record("environment", [dev(false, 404)])));
  expect(other).toContain("Yours gives a different result.");
  expect(other).toContain("Your environment Different result HTTP 404");
  expect(other).not.toContain("Works");
  const alone = text(comparison(record("environment", [])));
  expect(alone).not.toMatch(/yours|Your environment|Works/);
});

it("compares with and without the earlier requests", () => {
  const out = text(comparison(record("history", [dev(true, 500), none(false, 200)])));
  expect(out).toContain("Fails only after the earlier requests.");
  expect(out).toContain("With the 2 earlier requests Same error HTTP 500");
  expect(out).toContain("Without them Works HTTP 200");
  expect(out).toContain("Your environment: Same error HTTP 500");
  const alone = text(comparison(record("history", [])));
  expect(alone).toContain("Fails after the earlier requests.");
  expect(alone).not.toMatch(/only|Without them|Your environment/);
});

it("says plainly when the cause was not isolated", () => {
  const all = text(comparison(record("not-isolated", [dev(true, 500), none(true, 500)])));
  expect(all).toContain("Fails in every environment we tried. The cause was not isolated.");
  const some = text(comparison(record("not-isolated", [none(true, 500)])));
  expect(some).toContain("The cause was not isolated.");
  expect(some).not.toContain("every environment");
});

it("shows only the matched line without needs, and nothing without either", () => {
  const plain = record("history", []);
  delete plain.needs;
  plain.matched!.notes = ["Production had 8 CPUs; the replay had 2."];
  const out = text(comparison(plain));
  expect(out).toBe("Replayed on postgres:17.12-trixie 2 CPUs 4 GiB memory Production had 8 CPUs; the replay had 2.");
  delete plain.matched;
  expect(comparison(plain)).toBe("");
});

it("reads the replay status defensively", () => {
  const made = record("history", []);
  const replay = made.timeline.find(s => s.step === "replay")!;
  replay.detail = "GET /a 200 (prod 201) | GET /b 503";
  expect(replayStatus(made)).toBe(503);
  replay.detail = undefined;
  expect(replayStatus(made)).toBeUndefined();
  expect(text(comparison(made))).not.toContain("HTTP");
});

it("escapes everything from the record", () => {
  const evil = `"><img src=x onerror=alert(1)>`;
  const made = record("environment", [{ ...dev(false, 200), detail: evil }]);
  made.matched = { image: evil, services: [evil], cpus: 2, memoryMiB: 512, notes: [evil] };
  made.occurrences = { count: 2, firstAt: evil, lastAt: evil };
  expect(comparison(made) + seen(made, true)).not.toContain("<img");
});

it("counts repeats only from two", () => {
  const made = record("history", []);
  expect(text(seen(made))).toBe("Seen 3 times");
  expect(text(seen(made, true))).toContain(", first ");
  made.occurrences!.count = 1;
  expect(seen(made)).toBe("");
});
