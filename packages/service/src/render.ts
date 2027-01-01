import type { Again, CapsuleRecord, TimelineStep, Variation } from "@bugfork/contract";
import type { Verification } from "./service.ts";

// Digits large enough to read in a screen recording.
const FONT: Record<string, string[]> = {
  "0": ["███", "█ █", "█ █", "█ █", "███"], "1": [" █ ", "██ ", " █ ", " █ ", "███"],
  "2": ["███", "  █", "███", "█  ", "███"], "3": ["███", "  █", "███", "  █", "███"],
  "4": ["█ █", "█ █", "███", "  █", "  █"], "5": ["███", "█  ", "███", "  █", "███"],
  "6": ["███", "█  ", "███", "█ █", "███"], "7": ["███", "  █", "  █", "  █", "  █"],
  "8": ["███", "█ █", "███", "█ █", "███"], "9": ["███", "█ █", "███", "  █", "███"],
};

const tty = () => process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code: number, value: string) => (tty() ? `\x1b[${code}m${value}\x1b[0m` : value);
export const bold = (v: string) => paint(1, v);
export const dim = (v: string) => paint(2, v);
export const green = (v: string) => paint(32, v);
export const red = (v: string) => paint(31, v);

export function bigMs(ms: number): string {
  const digits = String(Math.round(ms)).split("");
  return [0, 1, 2, 3, 4]
    .map((row) => "    " + digits.map((d) => FONT[d]![row]).join(" ") + (row === 4 ? "  ms" : ""))
    .join("\n");
}

export function renderStep(step: TimelineStep): string {
  const mark = step.ok ? green("✓") : red("✗");
  const head = `${mark} ${bold(step.step.toUpperCase())}${step.detail ? `  ${dim(step.detail)}` : ""}`;
  return `${head}\n${(step.ok ? green : red)(bigMs(step.ms))}\n`;
}

export function renderVerification({ passed, reproduced, status, answer, again, ms }: Verification): string {
  return [
    `${passed ? green("✓") : red("✗")} ${bold(passed ? "PASSED" : "FAILED")}  HTTP ${status}${reproduced ? ", the same error" : ""}  ${ms} ms`,
    ...(answer ? [`  ${answer.message}`] : []),
    ...(again ? [`  sent ${again.statuses.length} more times: ${againText(again)}`] : []),
    ...(answer?.differences ?? []).flatMap((d) => [`    ${bold(d.field)}`, `      this fix      ${d.got}`, `      working copy  ${d.working}`]),
    ...(answer?.leftOut ? [`  not compared: ${answer.leftOut.join(", ")}`] : []),
  ].join("\n");
}

export const NEEDS = {
  environment: "fails in production's environment, not in the developer's",
  history: "needs the earlier requests",
  "not-isolated": "not isolated by these checks",
};

export function renderNeeds({ needs }: CapsuleRecord): string[] {
  if (!needs) return ["  needs    unknown: no control run has finished"];
  return [
    `  needs    ${bold(NEEDS[needs.verdict])}`,
    ...needs.controls.map((c) =>
      `    ${c.name.padEnd(16)} ${c.reproduced ? "same error    " : "not reproduced"}  HTTP ${c.status}  ${String(c.ms).padStart(7)} ms  ${dim(c.detail ?? "")}`),
  ];
}

/** What happened to the same request after it worked. Only answers that worked count as staying fixed. */
export function againText({ statuses, errorOn }: Again): string {
  if (errorOn) return `comes back on request ${errorOn}`;
  if (statuses.every((s) => s >= 200 && s < 400)) return "stays fixed";
  if (statuses.includes(0)) return `then no answer on request ${statuses.indexOf(0) + 2}`;
  return `then HTTP ${statuses.join(" and ")}, not the same error`;
}

export function renderDiagnosis({ diagnosis: d }: CapsuleRecord): string[] {
  if (!d) return [];
  const place = (p: { file: string; line: number }) => `${p.file}:${p.line}`;
  return [
    `  starts   ${bold(place(d.where))}  ${dim(d.error.message.split("\n")[0]!)}`,
    ...(d.tries.length && d.untouched ? [`    ${"nothing changed".padEnd(40)} HTTP ${d.untouched.status}  ${String(d.untouched.ms).padStart(6)} ms`] : []),
    ...d.tries.map((t) => `    ${`${t.variable} = ${t.working}`.slice(0, 40).padEnd(40)} HTTP ${t.status}  ${String(t.ms).padStart(6)} ms  ${t.fixed ? (t.sameAnswer === false ? "no error, another answer" : green("works")) : ""}${t.fixed && t.again ? `, ${againText(t.again)}` : ""}`),
    ...(d.sizes ? [`  memory   ${d.sizes.map((s) => `${s.memoryMiB / 1024} GiB ${s.works ? green("works") : "fails"}`).join(", ")}`] : []),
    ...(d.incomplete ? [`  not finished: ${d.incomplete}`] : []),
    ...(d.cause ? [`  cause    ${bold(d.cause.variable)} on ${place(d.cause)}: ${d.cause.failing} fails, ${d.cause.working} works${d.cause.again ? `, ${againText(d.cause.again)}` : ""}`] : []),
  ];
}

const OUTCOME: Record<Variation["outcome"], string> = { works: green("works"), "same-error": "same error", other: dim("another error"), "not-run": dim("not tried") };

export function renderVariations(tried: Variation[]): string[] {
  const width = Math.min(48, Math.max(0, ...tried.map((v) => v.what.length)));
  return tried.map((v) => `    ${v.layer.padEnd(8)} ${v.what.slice(0, width).padEnd(width)}  ${OUTCOME[v.outcome]}  ${dim(`${v.ms} ms${v.detail ? `, ${v.detail}` : ""}`)}`);
}

export function renderSpace({ space }: CapsuleRecord): string[] {
  if (!space) return [];
  if (space.incomplete && !space.tried.length) return [`  parts    not finished: ${space.incomplete}`];
  return [
    `  parts    ${bold(`${space.tried.length} changed one by one`)} in ${(space.ms / 1000).toFixed(0)} s${space.skipped ? `, ${space.skipped} not tried` : ""}`,
    ...renderVariations(space.tried),
    ...(space.incomplete ? [`    not finished: ${space.incomplete}`] : []),
  ];
}

export function renderRecord(record: CapsuleRecord): string {
  const { bundle, matched, occurrences } = record;
  const lines = [
    `${bold(record.id)}  ${record.status}`,
    `  app      ${bundle.app.name} @ ${bundle.app.commit}`,
    `  error    ${bundle.error.name}${bundle.error.message ? `: ${bundle.error.message}` : ""}`,
    `  trail    ${bundle.trail.length} requests, then ${bundle.trigger.method} ${bundle.trigger.path}`,
    `  redacted kept ${bundle.redaction.kept.length}, pseudonymised ${bundle.redaction.pseudonymised.length}, dropped ${bundle.redaction.dropped.length}`,
    ...(occurrences ? [`  seen     ${occurrences.count}x, first ${occurrences.firstAt}, last ${occurrences.lastAt}`] : []),
    ...(matched
      ? [
          `  matched  ${matched.image}, ${matched.cpus} CPUs, ${matched.memoryMiB} MiB`,
          `    services ${matched.services.join(", ") || "-"}`,
          ...(matched.notes ?? []).map((note) => `    ${note}`),
        ]
      : []),
    ...renderNeeds(record),
    ...renderDiagnosis(record),
    ...(record.neighbours ?? []).flatMap((n) => [`  others   ${bold(n.summary)}`, ...(n.affected.length > 1 ? [`    ${n.affected.join(", ")}`] : [])]),
    ...renderSpace(record),
    `  point    ${record.pointId ?? "-"}`,
    `  expires  ${record.expiresAt}`,
    "  timeline",
    ...record.timeline.map((s) => `    ${s.ok ? "✓" : "✗"} ${s.step.padEnd(8)} ${String(s.ms).padStart(7)} ms  ${dim(s.detail ?? "")}`),
    `  forks    ${record.forks.length ? "" : "-"}`,
    ...record.forks.map((f) => `    ${f.machineId}  ${f.purpose}  ${f.by}  ${f.createdAt}`),
  ];
  return lines.join("\n");
}
