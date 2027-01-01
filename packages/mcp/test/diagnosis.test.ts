import { expect, it } from "vitest";
import type { Diagnosis } from "@bugfork/contract";
import { diagnosisSummary } from "../src/diagnosis.js";

const at = { file: "/app/a.js", line: 3, function: "f" };
const base: Diagnosis = { error: { name: "TypeError", message: "x" }, where: at, frames: [{ ...at, reached: true, differences: [] }], node: { failing: "v20", working: "v18" }, comparedWith: "dev-environment", tries: [], ms: 1 };

it("names the value only when a fork proved it", () => {
  expect(diagnosisSummary({ ...base, cause: { ...at, variable: "url", failing: '""', working: "undefined", sameAnswer: true } })).toContain('url is "" here and undefined in');
  expect(diagnosisSummary({ ...base, cause: { ...at, variable: "url", failing: '""', working: "undefined", sameAnswer: false } })).toContain("may only avoid the error");
});
it("says whether it stays fixed, only when that was checked", () => {
  const cause = { ...at, variable: "url", failing: '""', working: "missing", sameAnswer: true };
  const text = (again?: NonNullable<Diagnosis["cause"]>["again"]) => diagnosisSummary({ ...base, cause: { ...cause, again } });
  expect(text({ statuses: [500, 500], errorOn: 2, ms: 1 })).toContain("the same error comes back on request 2");
  expect(text({ statuses: [200, 200], ms: 1 })).toContain("It stays fixed");
  expect(text({ statuses: [409, 409], ms: 1 })).toContain("answered HTTP 409 and 409, not the same error");
  expect(text()).not.toMatch(/stays|again/);
});
it("says so when no value explains it", () => {
  expect(diagnosisSummary(base)).toContain("Node v20, the working one v18");
  expect(diagnosisSummary({ ...base, comparedWith: undefined })).toContain("no working copy");
  expect(diagnosisSummary(undefined)).toBeUndefined();
});
