import type { AuditEntry, CapsuleRecord, TimelineStep } from "@bugfork/contract";
import { comparison, esc, seen } from "./compare.js";

type Snapshot = { capsules: CapsuleRecord[]; audit: AuditEntry[]; demo: boolean };
const tabs = { timeline: "Timeline", redaction: "Redaction", bundle: "Bundle", activity: "Forks & audit" };
type Tab = keyof typeof tabs;
const names: Record<TimelineStep["step"], string> = {
  ingest: "Verify signature", image: "Import image", boot: "Boot microVM", seed: "Seed state",
  replay: "Replay requests", verify: "Match fingerprint", capture: "Capture point", control: "Control run", diagnose: "Find the cause", neighbours: "Try other values", space: "Change one part at a time",
  fork: "Start fork", reset: "Reset fork",
};
const symbols = {
  check: "M5 12l5 5L19 7", cross: "M6 6l12 12M6 18L18 6",
  copy: "M8 8h12v13H8zM15 5V3H4v13h1",
  fork: "M6 8a3 3 0 1 1 0-6 3 3 0 0 1 0 6M18 8a3 3 0 1 1 0-6 3 3 0 0 1 0 6M12 22a3 3 0 1 1 0-6 3 3 0 0 1 0 6M6 8v2q0 2 3 2h6q3 0 3-2V8M12 12v4",
};
const icon = (name: keyof typeof symbols) =>
  `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${symbols[name]}"/></svg>`;
const el = (id: string) => document.getElementById(id)!;
const time = (at: string) => `<time title="${esc(at)}">${esc(at.slice(11, 19))}</time>`;
const date = (at: string) => esc(at.slice(0, 10));
const link = (id: string, tab: Tab) => "#" + encodeURIComponent(id) + "/" + tab;
const rendered = new Map<string, string>();
function render(id: string, html: string) {
  if (rendered.get(id) === html) return;
  el(id).innerHTML = html;
  rendered.set(id, html);
}
function status(record: CapsuleRecord) {
  const state = record.status;
  const tone = ["failed", "not-reproduced"].includes(state) ? "bad" :
    ["captured", "reproduced"].includes(state) ? "good" : "neutral";
  return `<span class="state ${tone}">${esc(state.replaceAll("-", " "))}</span>`;
}

const compactPath = (path: string) => path.replace(/\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/gi, "…");

function timeline(record: CapsuleRecord) {
  const observed = record.reproducedFingerprint;
  const match = observed === record.bundle.error.fingerprint;
  const mismatch = record.status === "not-reproduced" || (!!observed && !match);
  const verdict = !observed && !mismatch ? "" : `<span class="verdict ${match ? "good" : "bad"}">
    ${icon(match ? "check" : "cross")} Fingerprint ${match ? "matched" : "mismatch"}
    ${observed ? `<code title="${esc(observed)}">${esc(observed.slice(0, 10))}</code>` : ""}</span>`;
  return `<div class="section-title"><h2>Reproduction timeline</h2>${verdict}</div>
    ${record.timeline.length ? `<ol class="steps">${record.timeline.map(step => {
      // The service uses "verify" both for reproduction and later checks inside a fork.
      const fix = step.step === "verify" && step.detail?.startsWith("fix check in ");
      const ok = step.ok && !(step.step === "verify" && !fix && mismatch);
      let detail = step.detail ?? "";
      if (fix) detail = detail.replace(/^fix check in [^:]+: /, "");
      else if (step.step === "verify" && match) detail = observed.slice(0, 10) + "…";
      else if (step.step === "replay") detail = compactPath(detail).replace(/(?: · HTTP)? (\d{3})$/, " · HTTP $1");
      return `
      <li class="${ok ? "" : "failure"}">
        ${time(step.startedAt)}
        <span class="node">${icon(ok ? "check" : "cross")}</span>
        <strong>${fix ? "Check fix" : esc(names[step.step] ?? step.step)}</strong>
        <span class="detail" title="${esc(step.detail ?? "")}">${esc(detail || (ok ? "" : "Failed"))}</span>
        <span class="duration">${esc(step.ms.toLocaleString("en-US"))}<small>ms</small></span>
      </li>`; }).join("")}</ol>` : '<p class="empty">Waiting for the first step…</p>'}`;
}

// Inspect only fields present in the redacted bundle. Never infer a removed value.
function sample(bundle: CapsuleRecord["bundle"], path: string) {
  let value: unknown = bundle;
  for (const key of path.replaceAll("[]", ".0").split(".")) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, key)) return "";
    value = (value as Record<string, unknown>)[key];
  }
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") return "";
  return `<span class="sample">${esc(String(value).slice(0, 64))}</span>`;
}

function report(record: CapsuleRecord) {
  const report = record.bundle.redaction;
  const groups = ["kept", "pseudonymised", "dropped"] as const;
  return `<div class="section-title"><h2>Redaction report</h2><code>${esc(report.policy)}</code></div>
    <div class="columns">${groups.map(group => `<section class="${group}">
      <h3>${group} <span>${report[group].length}</span></h3>
      <ul>${report[group].map(path => {
        const dot = path.lastIndexOf(".");
        return `<li title="${esc(path)}"><code>${esc(path.slice(dot + 1))}</code>
          ${group === "dropped" ? "" : sample(record.bundle, path)}
          <small>${dot < 0 ? "" : esc(path.slice(0, dot))}</small></li>`;
      }).join("") || "<li>None</li>"}</ul>
    </section>`).join("")}</div>
    <a class="action" href="${link(record.id, "bundle")}">View redacted bundle</a>`;
}

function activity(record: CapsuleRecord, audit: AuditEntry[]) {
  const entries = audit.filter(e => e.capsuleId === record.id).sort((a, b) => b.at.localeCompare(a.at));
  return `<h2>Active forks</h2>
    <ul class="events">${record.forks.map(f => `<li>
      <span>${date(f.createdAt)} ${time(f.createdAt)}</span>
      <strong>${icon("fork")} ${esc(f.purpose)}</strong><span>${esc(f.by)}</span><code>${esc(f.machineId)}</code>
    </li>`).join("") || "<li>No active forks</li>"}</ul>
    <h2>Audit log</h2>
    <ul class="events">${entries.map(e => `<li>
      <span>${date(e.at)} ${time(e.at)}</span>
      <strong>${esc(e.action)}</strong><span>${esc(e.actor)}</span><code>${esc(e.detail ?? "")}</code>
    </li>`).join("") || "<li>No audit events for this capsule</li>"}</ul>`;
}

let data: Snapshot | undefined;
function draw() {
  if (!data) return;
  const [id, route] = location.hash.slice(1).split("/");
  const tab = route && Object.hasOwn(tabs, route) ? route as Tab : "timeline";
  const records = data.capsules;
  const record = id ? records.find(r => encodeURIComponent(r.id) === id) : records[0];
  el("demo").hidden = !data.demo;
  el("count").textContent = String(records.length);
  render("list", records.map(r => `<a href="${link(r.id, tab)}" ${r === record ? 'aria-current="page"' : ""}>
    <div><strong>${esc(r.bundle.app.name)}</strong>${status(r)}</div>
    <span class="error-name" title="${esc(r.bundle.error.name)}">${esc(r.bundle.error.name)}</span>
    ${seen(r)}
    <div><code title="${esc(r.id)}">${esc(r.id.slice(0, 12))}…</code>${time(r.bundle.createdAt)}</div>
  </a>`).join(""));
  if (!record) {
    render("issue", "");
    render("tabs", "");
    render("view", `<p class="empty">${id ? "Capsule unavailable. Select another capsule." : "Waiting for a capsule…"} </p>`);
    return;
  }
  const { bundle: b } = record;
  render("issue", `
    <div class="identity"><code>${esc(record.id)}</code>${status(record)}</div>
    <h1>${esc(b.error.name)}</h1>
    ${comparison(record)}
    <div class="metadata"><code title="${esc(b.trigger.path)}">${esc(b.trigger.method)} ${esc(compactPath(b.trigger.path))}</code>
      <span>${esc(b.app.name)} @ <code>${esc(b.app.commit.slice(0, 8))}</code></span>
      <span>${date(b.createdAt)} ${time(b.createdAt)} UTC</span>
      ${seen(record, true)}
      ${b.trigger.query.timezone ? `<span>Timezone <code>${esc(b.trigger.query.timezone)}</code></span>` : ""}
      ${b.environment?.services.map(s => s.image ? `<span>Image <code>${esc(s.image)}</code></span>` : "").join("") ?? ""}
    </div>`);
  render("tabs", Object.entries(tabs).map(([key, title]) =>
    `<a href="${link(record.id, key as Tab)}" ${key === tab ? 'aria-current="page"' : ""}>${title}</a>`).join(""));
  if (tab === "timeline") render("view", timeline(record));
  if (tab === "redaction") render("view", report(record));
  if (tab === "activity") render("view", activity(record, data.audit));
  if (tab === "bundle") {
    const json = JSON.stringify(b, null, 2);
    render("view", `<div class="section-title"><h2>Redacted bundle</h2>
      <button class="action" id="copy">${icon("copy")}Copy JSON</button></div><pre tabindex="0">${esc(json)}</pre>`);
    el("copy").onclick = async function () {
      const button = el("copy");
      try { await navigator.clipboard.writeText(json); button.textContent = "Copied"; }
      catch { button.textContent = "Select text to copy"; }
      setTimeout(() => { button.innerHTML = icon("copy") + "Copy JSON"; }, 2000);
    };
  }
}

async function poll() {
  const status = el("status");
  try {
    const response = await fetch("/data", { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error();
    data = await response.json() as Snapshot;
    data.capsules.sort((a, b) => b.bundle.createdAt.localeCompare(a.bundle.createdAt));
    draw();
    status.className = "good";
    status.textContent = "Connected";
  } catch {
    status.className = "bad";
    status.textContent = "Offline · retrying";
    if (!data) render("view", '<p class="empty">Cannot reach the service. Check the API URL and token.</p>');
  } finally { setTimeout(poll, 2000); }
}

window.addEventListener("hashchange", () => { draw(); window.scrollTo(0, 0); });
void poll();
