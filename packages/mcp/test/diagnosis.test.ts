import { expect, it } from "vitest";
import type { Diagnosis } from "@bugfork/contract";
import { diagnosisSummary } from "../src/diagnosis.js";

const at = { file: "/app/a.js", line: 3, function: "f" };
const base: Diagnosis = { error: { name: "TypeError", message: "x" }, where: at, frames: [{ ...at, reached: true, differences: [] }], node: { failing: "v20", working: "v18" }, comparedWith: "dev-environment", tries: [], ms: 1 };

it("names the value only when a fork proved it", () => {
  expect(diagnosisSummary({ ...base, cause: { ...at, variable: "url", failing: '""', working: "undefined", sameAnswer: true } })).toContain('url is "" here and undefined in');
  expect(diagnosisSummary({ ...base, cause: { ...at, variable: "url", failing: '""', working: "undefined", sameAnswer: false } })).toContain("may only avoid the error");
});
it("says so when no value explains it", () => {
  expect(diagnosisSummary(base)).toContain("Node v20, the working one v18");
  expect(diagnosisSummary({ ...base, comparedWith: undefined })).toContain("no working copy");
  expect(diagnosisSummary(undefined)).toBeUndefined();
});
