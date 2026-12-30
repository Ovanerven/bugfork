import type { CapsuleRecord, TimelineStep } from "@capsule/contract";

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

export function renderRecord(record: CapsuleRecord): string {
  const { bundle } = record;
  const lines = [
    `${bold(record.id)}  ${record.status}`,
    `  app      ${bundle.app.name} @ ${bundle.app.commit}`,
    `  error    ${bundle.error.name}${bundle.error.message ? `: ${bundle.error.message}` : ""}`,
    `  trail    ${bundle.trail.length} requests, then ${bundle.trigger.method} ${bundle.trigger.path}`,
    `  redacted kept ${bundle.redaction.kept.length}, pseudonymised ${bundle.redaction.pseudonymised.length}, dropped ${bundle.redaction.dropped.length}`,
    `  point    ${record.pointId ?? "-"}`,
    `  expires  ${record.expiresAt}`,
    "  timeline",
    ...record.timeline.map((s) => `    ${s.ok ? "✓" : "✗"} ${s.step.padEnd(8)} ${String(s.ms).padStart(7)} ms  ${dim(s.detail ?? "")}`),
    `  forks    ${record.forks.length ? "" : "-"}`,
    ...record.forks.map((f) => `    ${f.machineId}  ${f.purpose}  ${f.by}  ${f.createdAt}`),
  ];
  return lines.join("\n");
}
