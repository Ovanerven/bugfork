// Is the fixed app's answer the right one? A copy that works answered the same request twice, and what was the same
// both times is what a fix has to answer too. The answers stay in the service: no fork ever holds them.
import { hideIn, shown } from "./diagnose.ts";
import type { GuestResponse } from "./guest.ts";

export interface Answer { at: string; status: number; location?: string; body: string }
/** What a working copy answered, or why there is nothing to compare with. */
export interface Reference { from: "dev-environment" | "no-history"; answers?: [Answer, Answer]; why?: string }

export interface AnswerCheck {
  result: "same" | "different" | "not-compared";
  /** One or two sentences for a person or an agent. */
  message: string;
  /** Without secrets, and the first few only. */
  differences?: Difference[];
  /** Fields that the working copy itself does not answer the same way twice. */
  leftOut?: string[];
  /** A person said that another answer is right. */
  accepted?: true;
}
interface Difference { field: string; got: string; working: string }

const LIMIT = 256 * 1024;
const MAX_SHOWN = 8;
const COPY = { "dev-environment": "the developer's environment", "no-history": "the copy without the earlier requests" };
const WHOLE = "the body";

export const answerOf = ({ status, headers, body }: GuestResponse): Answer =>
  ({ at: new Date().toISOString(), status, ...(headers.location ? { location: headers.location } : {}), body });

export const tooLarge = (answer: Answer) => answer.body.length > LIMIT;

const parse = (text: string): unknown => { try { return JSON.parse(text); } catch { return undefined; } };
const isContainer = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const kind = (v: unknown) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);
const text = (v: unknown) => (v === undefined ? "missing" : JSON.stringify(v));
const inside = (path: string, key: string, list: boolean) => (list ? `${path}[${key}]` : /^[\w$-]+$/.test(key) ? `${path && `${path}.`}${key}` : `${path}[${JSON.stringify(key)}]`);

/** The time or the day on which the answer was given. It is right when it moves along with the clock. */
function isNow(value: unknown, at: string): boolean {
  if (typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value)) return value === at.slice(0, 10);
  const time = typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(value) ? Date.parse(value)
    : typeof value === "number" ? (value > 1e11 ? value : value * 1000) : NaN;
  return Math.abs(time - Date.parse(at)) < 60_000;
}

/** The place and the parameters of a redirect apart: a token that is new each time says nothing about the page it goes to. */
function redirect(location: string | undefined): unknown {
  if (location === undefined) return undefined;
  try {
    const base = "http://app.invalid";
    const { origin, pathname, searchParams, hash } = new URL(location, base);
    return { to: (origin === base ? "" : origin) + pathname, ...(searchParams.size ? { query: Object.fromEntries(searchParams) } : {}), ...(hash ? { hash } : {}) };
  } catch {
    return { to: location };
  }
}

/** The part of a long text where it starts to differ. */
function around(a: string, b: string): [string, string] {
  let n = 0;
  while (n < a.length && a[n] === b[n]) n++;
  const cut = (s: string) => (n > 40 ? "…" : "") + s.slice(Math.max(0, n - 40), n + 80) + (s.length > n + 80 ? "…" : "");
  return [cut(a), cut(b)];
}

export function compare(reference: Reference | undefined, got: Answer): AnswerCheck {
  const not = (why: string): AnswerCheck => ({ result: "not-compared", message: `The answer was not compared: ${why}. Check it yourself.` });
  if (!reference?.answers) return not(reference?.why ?? "no working copy answered this request");
  const [first, second] = reference.answers;
  const copy = COPY[reference.from];
  const differences: Difference[] = [];
  const leftOut: string[] = [];
  let compared = 0;

  const walk = (path: string, a: unknown, b: unknown, c: unknown): void => {
    if (isContainer(a) && isContainer(b) && isContainer(c) && kind(a) === kind(b) && kind(a) === kind(c)) {
      const keys = new Set([...Object.keys(a), ...Object.keys(b), ...Object.keys(c)]);
      if (!keys.size) compared++;
      // Own fields only: an answer may have one that is called "constructor".
      const at = (v: Record<string, unknown>, key: string) => (Object.hasOwn(v, key) ? v[key] : undefined);
      for (const key of keys) walk(inside(path, key, Array.isArray(a)), at(a, key), at(b, key), at(c, key));
      return;
    }
    const field = path || WHOLE;
    const varies = JSON.stringify(a) !== JSON.stringify(b) || isNow(a, first.at);
    // Of a value that varies, only its type is known. One that is the time has to be the time here too.
    const wrong = !varies ? JSON.stringify(a) !== JSON.stringify(c)
      : isNow(a, first.at) && isNow(b, second.at) ? !isNow(c, got.at) : kind(a) === kind(b) && kind(a) !== kind(c);
    if (wrong) differences.push({ field, got: shown(field, text(c)), working: shown(field, text(a)) });
    else if (varies) leftOut.push(field);
    else compared++;
  };

  // The status and the address of a redirect are part of the answer, also when the body cannot be compared.
  if (first.status !== second.status) return not(`${copy} answered HTTP ${first.status} and then HTTP ${second.status}`);
  let why: string | undefined;
  if (got.status !== first.status) differences.push({ field: "HTTP status", got: String(got.status), working: String(first.status) });
  else {
    if (first.location || got.location) walk("Location header", redirect(first.location), redirect(second.location), redirect(got.location));
    const [a, b, c] = [first, second, got].map((x) => parse(x.body));
    if (a !== undefined && b !== undefined) {
      if (c === undefined) differences.push({ field: WHOLE, got: "not JSON", working: "JSON" });
      else walk("", a, b, c);
    } else if (first.body !== second.body) why = `${copy} does not give the same text twice, and it is not JSON`;
    else if (first.body === got.body) compared++;
    else {
      const [g, w] = around(hideIn(got.body), hideIn(first.body));
      differences.push({ field: WHOLE, got: shown(WHOLE, g), working: shown(WHOLE, w) });
    }
    if (!why && !compared) why = `nothing in the answer stays the same when ${copy} is asked twice`;
  }

  const more = { ...(leftOut.length ? { leftOut: leftOut.slice(0, 20) } : {}) };
  // Without the earlier requests an empty cart can be the right answer: that it differs proves nothing against a fix.
  if (differences.length && reference.from === "no-history") {
    return { ...not(`${copy} answers something else, which the earlier requests can explain`), differences: differences.slice(0, MAX_SHOWN), ...more };
  }
  if (differences.length) {
    const list = differences.slice(0, 3).map((d) => `${d.field} is ${d.got}, there ${d.working}`).join("; ");
    return {
      result: "different",
      message: `The answer is not the one that ${copy} gives: ${list}${differences.length > 3 ? `; and ${differences.length - 3} more` : ""}.`,
      differences: differences.slice(0, MAX_SHOWN), ...more,
    };
  }
  if (why) return { ...not(why), ...more };
  return { result: "same", message: `The answer is the one that ${copy} gives${leftOut.length ? `, apart from ${leftOut.length} field${leftOut.length === 1 ? "" : "s"} that ${leftOut.length === 1 ? "varies" : "vary"} there too` : ""}.`, ...more };
}
