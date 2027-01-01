// What a failure depends on, and where else it happens. Around one failure is an environment: the fields of the request,
// the rows, the settings, the size of the machine and the versions on it. Each is changed on its own, in a fork or a
// machine of its own, and the same request is sent again. A part matters when the request works without it. No model is used.
import { REPLAY, type BundleV1, type Space, type Variation } from "@bugfork/contract";
import type { Answer } from "./answer.ts";
import { guestRequest, type GuestResponse } from "./guest.ts";
import { Limiter } from "./limiter.ts";

/** Forks for the parts of one failure, and rows of a table that are tried one by one. */
const MAX_CUTS = 40, MAX_ROWS = 8;
/** Three forks of a small machine at once, one of a large one: the host has other work too. */
const atOnce = (memoryMiB: number) => (memoryMiB > 2048 ? 1 : 3);

/** A part that can be left out. Its name has no value in it: that can be private. */
export interface Cut { layer: Variation["layer"]; what: string; from(bundle: BundleV1): void }
/** A machine to start anew, in place of a fork. Without an image it is production's. */
export interface Place { layer: "machine" | "version"; what: string; image?: string; cpus: number; memoryMiB: number }

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function cuts(bundle: BundleV1): Cut[] {
  const { trigger, state } = bundle;
  const keys = (of: unknown, layer: Cut["layer"], name: (key: string) => string, at: (b: BundleV1) => unknown): Cut[] =>
    isObject(of) ? Object.keys(of).map((key) => ({ layer, what: name(key), from: (b) => void delete (at(b) as Record<string, unknown>)[key] })) : [];
  // What the app would never see changed, such as a header that is set anew, needs no fork.
  const sent = (b: BundleV1) => JSON.stringify(guestRequest(80, "trigger", b.trigger));
  return [
    ...[...keys(trigger.query, "request", (k) => `query ${k}`, (b) => b.trigger.query),
    ...keys(trigger.headers, "request", (k) => `header ${k}`, (b) => b.trigger.headers),
    ...keys(trigger.body, "request", (k) => `body ${k}`, (b) => b.trigger.body)].filter((cut) => sent(without(bundle, cut)) !== sent(bundle)),
    ...Object.entries(state.tables).flatMap(([table, rows]): Cut[] => rows.length > MAX_ROWS
      ? [{ layer: "data", what: `all ${rows.length} rows of ${table}`, from: (b) => void (b.state.tables[table] = []) }]
      : rows.map((_, n) => ({ layer: "data", what: `${table} row ${n + 1}`, from: (b) => void b.state.tables[table]!.splice(n, 1) }))),
    ...keys(state.flags, "settings", (k) => `flag ${k}`, (b) => b.state.flags),
    ...keys(state.config, "settings", (k) => `setting ${k}`, (b) => b.state.config),
  ];
}

export function without(bundle: BundleV1, part: Cut): BundleV1 {
  const copy = structuredClone(bundle);
  part.from(copy);
  return copy;
}

/** Half and double production's size, within the operator's limits. */
export function sizes(size: { cpus: number; memoryMiB: number }, limit: { maxCpus: number; minMemoryMiB: number; maxMemoryMiB: number }): Place[] {
  const cpus = [...new Set([1, size.cpus * 2])].filter((n) => n !== size.cpus && n <= limit.maxCpus);
  const memory = [size.memoryMiB / 2, size.memoryMiB * 2].filter((n) => Number.isInteger(n) && n >= limit.minMemoryMiB && n <= limit.maxMemoryMiB);
  return [
    ...cpus.map((n): Place => ({ ...size, layer: "machine", what: `${n} CPU${n > 1 ? "s" : ""}`, cpus: n })),
    ...memory.map((n): Place => ({ ...size, layer: "machine", what: `${n} MiB of memory`, memoryMiB: n })),
  ];
}

export interface Tools {
  /** Sends the bundle's requests to a new fork of the machine before the first request. */
  fork(bundle: BundleV1): Promise<GuestResponse>;
  /** The same on a new machine. */
  boot(place: Place): Promise<GuestResponse>;
}

const path = (location: string | undefined) => location && new URL(location, "http://app.invalid").pathname;
/** As a working copy answers. Without one only 2xx: a redirect can be to the login page, which fixes nothing. */
const works = ({ status, headers }: GuestResponse, right?: Answer) =>
  (right ? status === right.status && path(headers.location) === path(right.location) : status >= 200 && status < 300);

export async function outcomeOf(bundle: BundleV1, run: () => Promise<GuestResponse>, right?: Answer): Promise<Pick<Variation, "outcome" | "status" | "detail" | "ms">> {
  const since = performance.now();
  const ms = () => Math.round(performance.now() - since);
  try {
    const got = await run(), { status, headers } = got;
    const outcome = headers[REPLAY.fingerprintHeader] === bundle.error.fingerprint ? "same-error" : works(got, right) ? "works" : "other";
    return { outcome, status, ms: ms() };
  } catch (error) {
    return { outcome: "not-run", detail: (error instanceof Error ? error.message : String(error)).slice(0, 300), ms: ms() };
  }
}

/** `same` is production's machine, `right` what a working copy answers. */
export async function search(tools: Tools, bundle: BundleV1, places: Place[], same: Place, right?: Answer): Promise<Space> {
  const since = performance.now();
  const forks = new Limiter(atOnce(same.memoryMiB));
  let made = 0;
  const fork = (part?: Cut) => forks.run(() => (made++, outcomeOf(bundle, () => tools.fork(part ? without(bundle, part) : bundle), right)));
  const space = (rest: Omit<Space, "forks" | "ms">): Space => ({ ...rest, forks: made, ms: Math.round(performance.now() - since) });

  const all = cuts(bundle), chosen = all.slice(0, MAX_CUTS);
  const [asIs, ...outcomes] = await Promise.all([fork(), ...chosen.map(fork)]);
  // Left alone it has to fail as before, or a request that works proves nothing.
  if (asIs!.outcome !== "same-error") return space({ tried: [], skipped: all.length, incomplete: "the failure did not come back when nothing was changed" });
  const tried: Variation[] = chosen.map(({ layer, what }, n) => ({ layer, what, ...outcomes[n]! }));

  // A new machine like production's has to fail too, or one that works proves nothing about its size or version.
  if (places.length && (await outcomeOf(bundle, () => tools.boot(same))).outcome !== "same-error") {
    return space({ tried, skipped: all.length - chosen.length, incomplete: "other machines were not tried, because a new one like production's did not fail the same way" });
  }
  // One after the other: each needs a machine's memory of its own.
  for (const place of places) tried.push({ layer: place.layer, what: place.what, ...(await outcomeOf(bundle, () => tools.boot(place), right)) });
  return space({ tried, skipped: all.length - chosen.length });
}
