// Who else has this problem. A request often holds a value from a list that the installed software knows, such as a
// time zone. The same request goes out with every other value of that list, to forks of the copy that fails and of the
// developer's. A value is affected when it gives the reported error in the first and works in the second. No model is used.
//
// Many values share a fork, so one may change what the next one gets: an app keeps state, a request can write data.
// So everything is sent twice, in new forks and in the opposite order, and only an outcome that stays the same counts.
import { createHash } from "node:crypto";
import type { BundleV1, Neighbours, NeighboursAfterFix, RequestRecord } from "@bugfork/contract";
import { guestRequest, replayRequest, sendMany, type Short } from "./guest.ts";
import type { Vm } from "./vm.ts";

type Kind = Neighbours["kind"];
interface Found { kind: Kind; value: string; paths: string[][] }

/** Time for one run over the list. What does not fit makes the result a sample. */
const BUDGET_MS = 30_000;
const REQUEST_MS = 10_000;
const MAX_FIELDS = 3;
const MAX_INPUT = 32e6;

const ZONE = /^(Africa|America|Antarctica|Arctic|Asia|Atlantic|Australia|Brazil|Canada|Chile|Etc|Europe|Indian|Mexico|Pacific|US)\/[\w+/-]+$/;
const LOCALE = /^[a-z]{2,3}([-_][A-Z][a-z]{3})?[-_][A-Z]{2}$/;

/** By form, and for two letters by the field's name too: "id", "is" and "CA" are mostly something else. */
function kindOf(path: string[], value: string): Kind | undefined {
  const name = path.at(-1)!;
  if (ZONE.test(value)) return "time zone";
  if (LOCALE.test(value) || (/lang|locale/i.test(name) && /^[a-z]{2,3}$/.test(value))) return "locale";
  return /country/i.test(name) && /^[A-Z]{2}$/.test(value) ? "country" : undefined;
}

/** "ta-IN,ta;q=0.9" is about its first language. */
const plain = (path: string[], value: string) => (path.at(-1)!.toLowerCase() === "accept-language" ? value.split(/[,;]/)[0]!.trim() : value);

/** The values of a known kind in the query, the headers and a JSON body. One that is there twice is one value. */
export function valuesIn(request: RequestRecord): Found[] {
  const found: Found[] = [];
  const walk = (at: unknown, path: string[]) => {
    if (typeof at === "object" && at !== null) return Object.entries(at).forEach(([key, value]) => walk(value, [...path, key]));
    if (typeof at !== "string") return;
    const value = plain(path, at);
    const kind = kindOf(path, value);
    if (!kind) return;
    const known = found.find((f) => f.kind === kind && f.value === value);
    if (known) known.paths.push(path);
    else found.push({ kind, value, paths: [path] });
  };
  for (const part of ["query", "headers", "body"] as const) walk(request[part], [part]);
  return found.slice(0, MAX_FIELDS);
}

export function withValue(request: RequestRecord, paths: string[][], value: string): RequestRecord {
  const copy = structuredClone(request);
  for (const path of paths) {
    const last = path.at(-1)!;
    const holder = path.slice(0, -1).reduce<any>((at, key) => at[key], copy);
    holder[last] = value;
  }
  return copy;
}

// What the Node in a machine knows. Its time zones have the old names that Chrome sends (Asia/Calcutta); the new ones,
// which Firefox sends, it accepts but does not list. Countries: without groups, test codes and codes that were replaced.
const LIST_SCRIPT = `
const kind = process.argv[1], reported = process.argv[2], letters = [..."abcdefghijklmnopqrstuvwxyz"];
const two = letters.flatMap((a) => letters.map((b) => a + b));
const names = new Intl.DisplayNames("en", { type: "region", fallback: "none" });
const countries = two.map((c) => c.toUpperCase()).filter((c) => names.of(c) && !["EU", "EZ", "UN", "QO", "XA", "XB", "ZZ"].includes(c) && Intl.getCanonicalLocales("und-" + c)[0] === "und-" + c);
const known = (l) => { try { return new Intl.NumberFormat(l).resolvedOptions().locale === l; } catch { return false; } };
const lists = {
  "time zone": () => [...Intl.supportedValuesOf("timeZone"), "UTC", ...("Africa/Asmara America/Argentina/Buenos_Aires America/Argentina/Catamarca America/Argentina/Cordoba America/Argentina/Jujuy America/Argentina/Mendoza " +
    "America/Atikokan America/Indiana/Indianapolis America/Kentucky/Louisville America/Nuuk Asia/Ho_Chi_Minh Asia/Kathmandu Asia/Kolkata Asia/Yangon Atlantic/Faroe Europe/Kyiv Pacific/Chuuk Pacific/Kanton Pacific/Pohnpei").split(" ")],
  country: () => countries,
  locale: () => { const all = [...two, ...two.flatMap((a) => letters.map((b) => a + b))].filter(known); return [...all, ...all.flatMap((l) => countries.map((c) => l + "-" + c)).filter(known)]; },
};
// One it accepts but does not list is known too. Anything else only looks like one, and can be somebody's data.
const accepts = { "time zone": () => !!new Intl.DateTimeFormat("en", { timeZone: reported }), country: () => countries.includes(reported), locale: () => known(reported.replaceAll("_", "-")) };
let real = false;
try { real = accepts[kind](); } catch {}
process.stdout.write(JSON.stringify({ values: lists[kind](), real }));
`;

const worked = ([status]: Short) => status >= 200 && status < 400;
const requests = (port: number, trigger: RequestRecord, paths: string[][], values: string[]) =>
  values.map((value) => ({ ...guestRequest(port, "trigger", withValue(trigger, paths, value)), timeoutMs: REQUEST_MS }));
/** Mixed, and the same on every run: when time runs out, what was sent is not only Africa and America. */
const mixed = (values: string[]) => {
  const key = (v: string) => createHash("sha256").update(v).digest("hex");
  return values.map((v) => [key(v), v] as const).sort(([a], [b]) => (a < b ? -1 : 1)).map(([, v]) => v);
};

export interface Tools {
  vm: Vm;
  appPort: number;
  /** Makes a fork and writes it down, so that it is removed whatever happens. */
  fork(pointId: string): Promise<string>;
  remove(machineId: string): Promise<void>;
}

/** `failing` and `working` are points of the two copies before the earlier requests. */
export async function neighbours({ vm, appPort, fork, remove }: Tools, bundle: BundleV1, failing: string, working: string): Promise<Neighbours[]> {
  /** A new fork of each copy, with the earlier requests sent, for as long as `run` takes. */
  async function both<T>(run: (bad: string, good: string) => Promise<T>): Promise<T> {
    const made: string[] = [];
    try {
      const started = await Promise.allSettled([failing, working].map(async (pointId, n) => {
        made[n] = await fork(pointId);
        for (const earlier of bundle.trail) await replayRequest(vm, made[n], appPort, "trail", earlier);
      }));
      for (const one of started) if (one.status === "rejected") throw one.reason;
      return await run(made[0]!, made[1]!);
    } finally {
      await Promise.all(made.filter(Boolean).map(remove));
    }
  }

  const results: Neighbours[] = [];
  for (const { kind, value: reported, paths } of valuesIn(bundle.trigger)) {
    const since = performance.now();
    const list = async (id: string) => {
      const ran = await vm.exec(id, ["node", "-e", LIST_SCRIPT, kind, reported]);
      if (ran.code !== 0) throw new Error(`the ${kind} list could not be read: ${ran.stderr.slice(0, 200)}`);
      // The app may write a locale with an underscore.
      const { values, real } = JSON.parse(ran.stdout) as { values: string[]; real: boolean };
      return { real, values: values.map((v) => (kind === "locale" && reported.includes("_") ? v.replaceAll("-", "_") : v)) };
    };
    const send = (bad: string, good: string, values: string[], budgetMs: number) =>
      Promise.all([bad, good].map((id) => sendMany(vm, id, requests(appPort, bundle.trigger, paths, values), budgetMs)));

    const first = await both(async (bad, good) => {
      const lists = await Promise.all([list(bad), list(good)]);
      if (!lists.some((l) => l.real)) return undefined;
      const all = [reported, ...mixed([...new Set(lists.flatMap((l) => l.values))].filter((v) => v !== reported))];
      // A large body, hundreds of times, is more than one command should carry. Then it is a sample.
      const values = all.slice(0, Math.max(1, Math.floor(MAX_INPUT / JSON.stringify(bundle.trigger).length)));
      const [a, b] = await send(bad, good, values, BUDGET_MS);
      return { known: all.length, values: values.slice(0, Math.min(a!.length, b!.length)), bad: a!, good: b! };
    });
    if (!first) continue;
    const back = [...first.values].reverse();
    // More time than it needs, because the reported value comes last.
    const [bad, good] = await both((a, b) => send(a, b, back, BUDGET_MS * 2));

    const rows = back.flatMap((value, n) => {
      const answers = [first.bad[back.length - 1 - n], bad![n], first.good[back.length - 1 - n], good![n]];
      if (answers.some((a) => !a)) return [];
      const [f1, f2, w1, w2] = answers as [Short, Short, Short, Short];
      const stable = worked(f1) === worked(f2) && worked(w1) === worked(w2);
      // The reported error, both times. A limit on requests or a timeout also fails, and says nothing about the value.
      const same = [f1, f2].every(([, error]) => error === bundle.error.fingerprint);
      return [{ value, stable, fails: !worked(f1), works: worked(w1), same }];
    });
    const broken = rows.filter((r) => r.stable && r.fails && r.works);
    const affected = broken.filter((r) => r.same);
    const own = affected.find((r) => r.value === reported);
    const result = {
      fields: paths.map((p) => p.join(".")), kind, reported, known: first.known, tested: rows.length,
      affected: own ? [reported, ...affected.map((r) => r.value).filter((v) => v !== reported).sort()] : [],
      otherError: own ? broken.length - affected.length : 0,
      failInBoth: rows.filter((r) => r.stable && !r.works).length,
      unstable: rows.filter((r) => !r.stable).length,
      ...(own ? {} : { incomplete: "the reported value itself did not fail and work as before between the others" }),
      ms: Math.round(performance.now() - since),
    };
    results.push({ ...result, summary: sentence(result) });
  }
  return results;
}

/** "Already there" and "too many requests": about sending so much to one app, not about the value. */
const REFUSED = new Set([409, 429]);

/** Sends the affected values to a fork with a fix. One that does not work is sent again, in the opposite order, before it counts. */
export async function afterFix(vm: Vm, machineId: string, port: number, trigger: RequestRecord, found: Neighbours[], answered: (status: number) => boolean): Promise<NeighboursAfterFix[]> {
  const paths = (n: Neighbours) => valuesIn(trigger).find((f) => f.kind === n.kind && f.value === n.reported)!.paths;
  const results: NeighboursAfterFix[] = [];
  for (const n of found) {
    const failed = async (values: string[]) => {
      if (!values.length) return { tested: 0, bad: [] };
      const got = await sendMany(vm, machineId, requests(port, trigger, paths(n), values), BUDGET_MS);
      return { tested: got.length, bad: values.slice(0, got.length).filter((_, i) => !answered(got[i]![0]) && !REFUSED.has(got[i]![0])) };
    };
    const { tested, bad } = await failed(n.affected);
    const again = await failed([...bad].reverse());
    // One there was no time to send again stays: it failed once.
    const fine = new Set([...bad].reverse().slice(0, again.tested).filter((v) => !again.bad.includes(v)));
    results.push({ fields: n.fields, kind: n.kind, affected: n.affected.length, tested, stillFail: bad.filter((v) => !fine.has(v)) });
  }
  return results;
}

function sentence(n: Omit<Neighbours, "summary">): string {
  const where = `${n.fields.join(" and ")} (${n.kind})`;
  if (n.incomplete) return `${where}: nothing can be said, ${n.incomplete}.`;
  const judged = n.tested - n.failInBoth - n.unstable - n.otherError;
  // When most fail for the developer too, another part of the request goes with the reported value, such as a text in its language.
  const mismatch = n.failInBoth > judged;
  const main = n.affected.length === 1 ? `${n.reported} is the only value found that fails`
    : n.affected.length === judged && !mismatch ? `all ${judged} values that could be judged fail, so the failure does not depend on this value`
    : `${n.reported} is 1 of ${n.affected.length} values that fail`;
  const notes = [
    n.tested < n.known ? `a sample: ${n.tested} of ${n.known} known values were sent` : `${n.tested} sent`,
    ...(n.failInBoth ? [`${n.failInBoth} not counted because they fail in the developer's environment too${mismatch ? " (the rest of the request may only fit the reported value, so more can be affected)" : ""}`] : []),
    ...(n.unstable ? [`${n.unstable} not counted because their outcome changed with the order`] : []),
    ...(n.otherError ? [`${n.otherError} not counted because they fail with another error`] : []),
  ];
  return `${where}: ${main}; ${notes.join(", ")}.`;
}
