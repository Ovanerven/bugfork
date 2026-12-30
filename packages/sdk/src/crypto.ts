import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { relative, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import type { BundleV1 } from "@capsule/contract";

type Unsigned = Omit<BundleV1, "signature">;

// Sort every object, including objects inside arrays. Arrays preserve replay order.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return "{" + Object.keys(obj).sort()
      .filter(k => obj[k] !== undefined)
      .map(k => JSON.stringify(k) + ":" + canonical(obj[k])).join(",") + "}";
  }
  return JSON.stringify(value);
}

export function sign(bundle: Unsigned | BundleV1, ingestSecret: string): string {
  const { signature: _, ...unsigned } = bundle as BundleV1;
  return createHmac("sha256", ingestSecret).update(canonical(unsigned)).digest("base64");
}

export function verify(bundle: BundleV1, ingestSecret: string): boolean {
  try {
    const expected = Buffer.from(sign(bundle, ingestSecret));
    const actual = Buffer.from(bundle.signature, "utf8");
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function hashSubject(id: string, hmacKey: string): string {
  return createHmac("sha256", hmacKey).update(id).digest("hex");
}

export function errorName(error: unknown): string {
  return error && typeof error === "object" && "name" in error && typeof error.name === "string"
    ? error.name : "Error";
}

export function frames(error: unknown, appRoot: string): string[] {
  if (!error || typeof error !== "object" || !("stack" in error) || typeof error.stack !== "string") return [];
  const result: string[] = [];
  for (const line of error.stack.split(/\r?\n/)) {
    const match = /^\s*at (?:async )?(?:(.+?) \()?(.+?):\d+:\d+\)?$/.exec(line);
    if (!match) continue;
    const [, fn = "<anonymous>", source] = match;
    if (!source || source.startsWith("node:") || /(?:^|[/\\])node_modules[/\\]/.test(source)) continue;
    const file = source.startsWith("file://") ? fileURLToPath(source) : source;
    const path = /^[A-Za-z]:[\\/]/.test(file) ? win32.relative(appRoot, file)
      : file.startsWith("/") ? relative(appRoot, file) : file;
    result.push(path.replaceAll("\\", "/") + ":" + fn);
  }
  return result;
}

export function fingerprint(error: unknown, appRoot = process.cwd()): string {
  const first = frames(error, appRoot)[0] ?? "";
  return createHash("sha1").update(errorName(error) + "|" + first).digest("hex");
}
