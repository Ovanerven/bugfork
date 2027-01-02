import { isIP } from "node:net";
import type { RedactionReport, RequestRecord } from "@bugfork/contract";
import { hashSubject } from "./crypto.ts";
import type { Policy, Row, Tables } from "./types.ts";

const secretKey = /pass|secret|token|key|auth|cookie|session|credential/i;
const paymentKey = /cvv|cvc|iban|securitycode|cardnumber|cardholder|^(?:pan|ccnumber|cardpan|creditcardpan|primaryaccountnumber)$/;
const secretValue = /(?:eyJ[\w-]+\.[\w-]+\.[\w-]*|(?:sk|pk)_[\w-]+|(?:AKIA|ASIA)[A-Z0-9]{16}|Bearer\s+\S+)/i;
const iso = /^\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d))?$/;
const identifier = /(?:^|[_-])(?:id|uuid)s?$|(?:Id|ID|Uuid|UUID)s?$/;
const email = /@[^\s@]+\.[^\s@]+/;
const cardBrands = /^(?:visa|mastercard|amex|american express|discover|jcb|unionpay|diners club)$/i;
const invalidKey = /[.\[\]@\s/]|^(__proto__|constructor|prototype)$/;
/** Names with a structure, as frameworks write them: where[roles][contains], ids[], person.name, @type. */
const structuredKey = /^@?[A-Za-z_][\w-]*(?:\[[\w. -]*\]|[./ ][\w-]+)*$/;
/** Words that only look like a secret: "author" has "auth" in it, and "monkey" has "key". */
const harmless = /^(?:(?:co)?author(?:s|ed|ids?)?|keywords?|keyboards?|keynotes?|(?:mon|don|tur|hoc)keys?|passengers?|passive|compass|secretary)$/i;
const personal = /email|phone|mobile|address|street|postcode|zipcode|name$|^(?:ip|clientip|remoteip|xforwardedfor|xrealip)$/;

const flatten = (key: string) => key.replace(/[_-]/g, "").toLowerCase();

function secretName(name: string) {
  if (!secretKey.test(name)) return false;
  const words = name.replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").split(/[^A-Za-z\d]+/);
  // What is left is read as one word as well, so that no way of writing "token" gets through.
  return secretKey.test(words.filter(word => !harmless.test(word)).join(""));
}

/** The names inside a structured key, or undefined when it can hold anything else. */
function partsOf(key: string) {
  if (key.length > 128 || !structuredKey.test(key) || email.test(key)) return undefined;
  const parts = key.split(/[^\w-]+/).filter(Boolean);
  return parts.some(part => invalidKey.test(part) || sensitive(part)) ? undefined : parts;
}

function luhn(digits: string) {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = Number(digits[i]);
    if (double) n = n * 2 - (n > 4 ? 9 : 0);
    sum += n;
    double = !double;
  }
  return sum % 10 === 0;
}

// IBAN length per country, from the SWIFT registry.
const ibanLength: Record<string, number> = Object.fromEntries((
  "AD24 AE23 AL28 AT20 AZ28 BA20 BE16 BG22 BH22 BI27 BR29 BY28 CH21 CR22 CY28 CZ24 DE22 DJ27 DK18 DO28 EE20 EG29 ES24 " +
  "FI18 FK18 FO18 FR27 GB22 GE22 GI23 GL18 GR27 GT28 HN28 HR21 HU28 IE22 IL23 IQ23 IS26 IT27 JO30 KW30 KZ20 LB28 LC32 LI21 " +
  "LT20 LU20 LV21 LY25 MC27 MD24 ME22 MK19 MN20 MR27 MT31 MU30 NI28 NL18 NO15 OM23 PK24 PL28 PS29 PT25 QA29 RO24 RS22 " +
  "RU33 SA24 SC31 SD18 SE24 SI19 SK24 SM27 SO23 ST25 SV28 TL23 TN24 TR26 UA29 VA22 VG24 XK20 YE30"
).split(" ").map(entry => [entry.slice(0, 2), Number(entry.slice(2))]));

function validIban(text: string) {
  const compact = text.replaceAll(" ", "").toUpperCase();
  const length = ibanLength[compact.slice(0, 2)];
  if (!length || compact.length < length) return false;
  let rest = 0;
  for (const char of compact.slice(4, length) + compact.slice(0, 4)) {
    const n = parseInt(char, 36);
    rest = (rest * (n > 9 ? 100 : 10) + n) % 97;
  }
  return rest === 1;
}

/** Anything shaped like an IBAN counts, mistyped ones too. Only next to a base64 "+", "/" or "=" must it be a valid one, because random base64 often has that shape. */
function hasIban(value: string) {
  for (const { index } of value.matchAll(/\b[A-Z]{2}\d{2}/gi)) {
    const shape = /^[A-Z]{2}\d{2}(?: ?[A-Z\d]){11,30}\b/i.exec(value.slice(index, index + 80))?.[0];
    if (!shape) continue;
    const inBase64 = /[+/]/.test(value[index - 1] ?? "") || /[+/=]/.test(value[index + shape.length] ?? "");
    if (!inBase64 || validIban(shape)) return true;
  }
  return false;
}

export function sensitive(value: string) {
  if (secretValue.test(value) || hasIban(value)) return true;
  return (value.match(/(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)/g) ?? [])
    .map(candidate => candidate.replace(/\D/g, ""))
    // A 13-digit run starting with 1 is a millisecond epoch timestamp (2001-2286), not a card: no 13-digit card IIN starts with 1.
    .some(digits => !(digits.length === 13 && digits[0] === "1") && luhn(digits));
}

type Category = "kept" | "pseudonymised" | "dropped";

export class Redactor {
  private readonly paths = {
    kept: new Set<string>(), pseudonymised: new Set<string>(), dropped: new Set<string>(),
  };
  private readonly keep: Set<string>;
  private readonly forbidden: Set<string>;
  private readonly key: string;
  private readonly remap: boolean;

  constructor(key: string, policy: Policy = {}) {
    this.key = key;
    this.keep = new Set(policy.keep);
    this.forbidden = new Set(policy.forbiddenTables?.map(t => t.toLowerCase()));
    this.remap = !!policy.remapIds;
  }

  report(): RedactionReport {
    return { policy: "default-v1", kept: [...this.paths.kept],
      pseudonymised: [...this.paths.pseudonymised], dropped: [...this.paths.dropped] };
  }

  merge(report: RedactionReport) {
    for (const kind of ["kept", "pseudonymised", "dropped"] as const) {
      for (const path of report[kind]) this.paths[kind].add(path);
    }
  }

  private mark(kind: Category, path: string, value?: unknown) {
    this.paths[kind].add(path);
    return value;
  }

  private allowed(path: string) {
    const short = path.replace(/^state\.(?:tables\.)?/, "").replaceAll("[]", "");
    const request = short.replace(/^(?:trigger|trail)\./, "");
    return this.keep.has(path) || this.keep.has(short) ||
      this.keep.has(request) || this.keep.has("request." + request);
  }

  /** Whether the policy has this path to the letter, with the brackets of a structured name. */
  private named(path: string) {
    const short = path.replace(/^(?:trigger|trail\[\])\./, "").replace(/^state\.(?:tables\.)?/, "");
    return [path, short, "request." + short].some(name => this.keep.has(name));
  }

  tables(input: Tables): Tables {
    const tables: Tables = {};
    for (const table of Object.keys(input)) {
      if (invalidKey.test(table) || sensitive(table)) {
        this.mark("dropped", "state.tables.[invalid]");
        continue;
      }
      const path = "state.tables." + table;
      if (this.forbidden.has(table.toLowerCase()) || secretName(table)) {
        this.mark("dropped", path);
        continue;
      }
      tables[table] = input[table]!.map(row => {
        if (/(?:^|[_-])cards?$/i.test(table)) return this.card(row, path + "[]");
        return this.object(row, path + "[]");
      });
    }
    return tables;
  }

  object(input: Row, path: string): Row {
    const output: Row = {};
    for (const key of Object.keys(input)) {
      // A structured name can hold data of a person, as in user[jane]. So it only leaves when the policy names it.
      const structured = invalidKey.test(key) && this.named(path + "." + key) ? partsOf(key) : undefined;
      if (!structured && (invalidKey.test(key) || sensitive(key))) {
        this.mark("dropped", path + ".[invalid]");
        continue;
      }
      if (secretName(key)) {
        this.mark("dropped", path + "." + key);
        continue;
      }
      const field = this.field(key, input[key], path + "." + key, structured);
      if (field !== undefined) output[key] = field;
    }
    return output;
  }

  private card(row: Row, path: string) {
    const brand = typeof row.brand === "string" && cardBrands.test(row.brand) ? row.brand : "visa";
    this.mark("dropped", path);
    return { brand, last4: "4242" };
  }

  /** `structured` has the names inside a key such as user[email], which the policy allowed. Every one of them counts. */
  private field(key: string, value: unknown, path: string, structured?: string[]): unknown {
    const names = structured ?? [key];
    // The name that says it is about a person decides, wherever it is: where[email][equals].
    const flat = flatten(names.find(name => personal.test(flatten(name))) ?? names.at(-1)!);
    if (secretName(key) || [...names, names.join("")].some(name => paymentKey.test(flatten(name)) || /(?:_pan|Pan|PAN)$/.test(name)) ||
        path.length > 1024 || path.split(".").length > 32) return this.mark("dropped", path);

    if (value instanceof Date && Number.isFinite(value.getTime())) value = value.toISOString();
    if (Array.isArray(value)) {
      return value.map(v => this.field(key, v, path + "[]", structured)).filter(v => v !== undefined);
    }
    if (value && typeof value === "object") {
      const row = value as Row;
      if (/cards?$/.test(flat) || ("brand" in row && ("last4" in row || "number" in row))) {
        return this.card(row, path);
      }
      if (/address$/.test(flat)) return this.fake("address", JSON.stringify(row), path);
      return this.object(row, path);
    }
    if (value === null || typeof value === "boolean") return this.mark("kept", path, value);
    if (typeof value !== "string" && !(typeof value === "number" && Number.isFinite(value))) {
      return this.mark("dropped", path);
    }
    const text = String(value);
    if (sensitive(text)) return this.mark("dropped", path);
    if (/email/.test(flat) || email.test(text)) return this.fake("email", text, path);
    if (/phone|mobile|telephone/.test(flat)) return this.fake("phone", text, path);
    if (/^(?:ip|ipaddress|clientip|remoteip|xforwardedfor|xrealip)$/.test(flat) || isIP(text)) {
      return this.fake("ip", text, path);
    }
    if (/address|street|postcode|zipcode/.test(flat)) return this.fake("address", text, path);
    if (/name$/.test(flat)) return this.fake("name", text, path);
    if (identifier.test(names.at(-1)!)) {
      if (!this.remap) return this.mark("kept", path, value);
      const hash = hashSubject(text, this.key);
      const id = typeof value === "number" ? parseInt(hash.slice(0, 7), 16) : "id_" + hash.slice(0, 24);
      return this.mark("pseudonymised", path, id);
    }
    if (typeof value === "number" || iso.test(text) || structured || this.allowed(path)) return this.mark("kept", path, value);
    return this.mark("dropped", path);
  }

  private fake(kind: string, value: string, path: string) {
    const hash = hashSubject(value, this.key).slice(0, 12);
    const n = parseInt(hash.slice(0, 8), 16);
    const fake = ({
      email: "user-" + hash + "@example.invalid",
      name: "Person " + hash,
      address: (n % 9999 + 1) + " Example Street",
      phone: "+155501" + String(n % 100000).padStart(5, "0"),
      ip: "192.0.2." + (n % 254 + 1),
    })[kind];
    return this.mark("pseudonymised", path, fake);
  }

  request(req: RequestRecord, path: "trigger" | "trail[]"): RequestRecord {
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(req.headers)) {
      const name = key.toLowerCase();
      const field = path + ".headers." + name;
      if (invalidKey.test(name) || sensitive(name)) this.mark("dropped", path + ".headers.[invalid]");
      else if (!this.allowed(field)) this.mark("dropped", field);
      else {
        const safe = this.field(name, value, field);
        if (typeof safe === "string") headers[name] = safe;
      }
    }
    if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(req.method) || !req.path.startsWith("/")) {
      throw new Error("Request cannot be represented in Bundle v1");
    }
    const route = req.path.split(/[?#]/, 1)[0]!.split("/").map((segment, i, parts) => {
      let decoded: string;
      try { decoded = decodeURIComponent(segment); } catch { decoded = segment; }
      if (sensitive(decoded) || email.test(decoded) || isIP(decoded) || secretName(parts[i - 1] ?? "")) {
        this.mark("dropped", path + ".path");
        return "[redacted]";
      }
      return segment;
    }).join("/");
    const query = this.object(req.query, path + ".query") as RequestRecord["query"];
    // Some values of a list would be another request. So all of them leave, or none.
    for (const [name, values] of Object.entries(query)) {
      if (Array.isArray(values) && values.length !== (req.query[name] as string[]).length) {
        delete query[name];
        this.mark("dropped", path + ".query." + name);
      }
    }
    return {
      method: req.method, path: route, query,
      headers, body: this.field("body", req.body, path + ".body") ?? null,
      at: iso.test(req.at) ? req.at : new Date().toISOString(),
      ...(path === "trail[]" && req.status !== undefined ? { status: req.status } : {}),
    };
  }
}
