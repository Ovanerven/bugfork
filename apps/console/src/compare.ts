import type { CapsuleRecord } from "@bugfork/contract";

// Pure HTML for what a failure needs. Every word comes from the record: a missing fact is left out.

export const esc = (s: unknown) => String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");

type Control = NonNullable<CapsuleRecord["needs"]>["controls"][number];
type Tone = "bad" | "good" | "neutral";

const marks: Record<Tone, string> = {
  bad: "M6 6l12 12M6 18L18 6", good: "M5 12l5 5L19 7", neutral: "M5 9h14M5 15h14",
};

/** The status the trigger answered in the replay. The service ends the step detail with it. */
export function replayStatus(record: CapsuleRecord) {
  const step = record.timeline.findLast(s => s.step === "replay" && s.ok);
  const found = /\s([1-5]\d\d)$/.exec(String(step?.detail ?? ""));
  return found ? Number(found[1]) : undefined;
}

const http = (status?: number) => status ? `HTTP ${esc(status)}` : "";
/** Only a 2xx or 3xx answer counts as working, the same rule as verify. */
const works = (c: Control) => !c.reproduced && c.status >= 200 && c.status < 400;
const outcome = (c: Control): [Tone, string] =>
  c.reproduced ? ["bad", "Same error"] : works(c) ? ["good", "Works"] : ["neutral", "Different result"];

function machine(record: CapsuleRecord) {
  const m = record.matched;
  if (!m) return "";
  const memory = m.memoryMiB >= 1024 ? `${Math.round(m.memoryMiB / 102.4) / 10} GiB` : `${m.memoryMiB} MiB`;
  return [...(m.services.length ? m.services : [m.image]).map(i => `<code>${esc(i)}</code>`),
    `${esc(m.cpus)} ${m.cpus === 1 ? "CPU" : "CPUs"}`, `${esc(memory)} memory`].map(v => `<span>${v}</span>`).join("");
}

function side(title: string, status: number | undefined, tone: Tone, word: string, extra = "") {
  return `<div class="side ${tone}">
    <h3>${esc(title)}</h3>
    <p class="result"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="${marks[tone]}"/></svg>
      <strong>${esc(word)}</strong>${status ? `<span>${http(status)}</span>` : ""}</p>
    ${extra}
  </div>`;
}
const detail = (c: Control) => c.detail ? `<p class="small">${esc(c.detail)}</p>` : "";
const controlSide = (title: string, c: Control) => side(title, c.status, ...outcome(c), detail(c));

export function comparison(record: CapsuleRecord) {
  const matched = machine(record);
  const notes = record.matched?.notes?.map(n => `<li>${esc(n)}</li>`).join("") ?? "";
  const noteList = notes ? `<ul class="notes" aria-label="Notes on the replay environment">${notes}</ul>` : "";
  const needs = record.needs;
  const matchedLine = matched ? `<p class="matched"><span>Replayed on</span>${matched}</p>` : "";
  if (!needs || !["environment", "history", "not-isolated"].includes(needs.verdict))
    return matched || notes ? `<div class="compare plain">${matchedLine}${noteList}</div>` : "";

  const dev = needs.controls.find(c => c.name === "dev-environment");
  const without = needs.controls.find(c => c.name === "no-history");
  const replayed = replayStatus(record);
  const same = record.reproducedFingerprint === record.bundle.error.fingerprint;
  const failed = (title: string, extra = "") =>
    side(title, replayed, "bad", same ? "Same error" : "Fails", extra);
  const n = record.bundle.trail.length;
  const earlier = n === 1 ? "earlier request" : "earlier requests";

  let headline: string, sides: string, below = matchedLine;
  if (needs.verdict === "environment") {
    headline = "Fails in production's environment." +
      (!dev ? "" : works(dev) ? " Works in yours." : dev.reproduced ? "" : " Yours gives a different result.");
    sides = failed("Production's environment", matched ? `<p class="facts">${matched}</p>` : "") +
      (dev ? controlSide("Your environment", dev) : "");
    below = "";
  } else if (needs.verdict === "history") {
    headline = `Fails ${without && !without.reproduced ? "only " : ""}after the earlier requests.`;
    sides = failed(n ? `With the ${n} ${earlier}` : "With the earlier requests") +
      (without ? controlSide("Without them", without) : "");
    if (dev) {
      const [tone, word] = outcome(dev);
      below = `<p class="extra ${tone}">Your environment: <strong>${word}</strong> ${http(dev.status)}</p>` + below;
    }
  } else {
    headline = dev?.reproduced && needs.controls.every(c => c.reproduced)
      ? "Fails in every environment we tried. The cause was not isolated."
      : "The cause was not isolated.";
    sides = failed("Production's environment") + (dev ? controlSide("Your environment", dev) : "") +
      (without ? controlSide("Without the earlier requests", without) : "");
  }
  return `<div class="compare">
    <h2>${headline}</h2>
    <div class="sides">${sides}</div>
    ${below}${noteList}
  </div>`;
}

const when = (at: string) => `<time title="${esc(at)}">${esc(at.slice(0, 16).replace("T", " "))}</time>`;

/** "Seen N times" for a capsule that stands for repeats of one failure. */
export function seen(record: CapsuleRecord, long = false) {
  const o = record.occurrences;
  if (!o || !(o.count > 1)) return "";
  return `<span class="seen">Seen ${esc(o.count)} times${long ? `, first ${when(o.firstAt)}, last ${when(o.lastAt)} UTC` : ""}</span>`;
}
