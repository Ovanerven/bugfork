import { resolve } from "node:path";

export interface Config {
  dataDir: string;
  ttlDays: number;
  ingestSecret?: string;
  apiToken?: string;
  /** Image reference; the bundle's commit is appended as the tag when it has none. */
  appImage?: string;
  appPort: number;
  cpus: number;
  memoryGiB: number;
  host: string;
  port: number;
  consoleOrigins: string[];
  /** What happens to the machine a point was taken of. */
  sourceAfterCapture: "remove" | "stop" | "keep";
  healthTimeoutSec: number;
  /** Run inside a fork by verify: restarts the app so that it loads the code on disk. */
  restartCmd: string;
  sweepSec: number;
  /** Id of a registry credential saved in the cluster, for a private app image. */
  registryCredential?: string;
}

function number(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number`);
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const after = env.CAPSULE_SOURCE_AFTER_CAPTURE || "remove";
  if (after !== "remove" && after !== "stop" && after !== "keep") {
    throw new Error("CAPSULE_SOURCE_AFTER_CAPTURE must be remove, stop or keep");
  }
  return {
    dataDir: resolve(env.CAPSULE_DATA_DIR || ".capsule-data"),
    ttlDays: number(env, "CAPSULE_TTL_DAYS", 7),
    ...(env.CAPSULE_INGEST_SECRET ? { ingestSecret: env.CAPSULE_INGEST_SECRET } : {}),
    ...(env.CAPSULE_TOKEN ? { apiToken: env.CAPSULE_TOKEN } : {}),
    ...(env.CAPSULE_APP_IMAGE ? { appImage: env.CAPSULE_APP_IMAGE } : {}),
    ...(env.CAPSULE_REGISTRY_CREDENTIAL ? { registryCredential: env.CAPSULE_REGISTRY_CREDENTIAL } : {}),
    appPort: number(env, "CAPSULE_APP_PORT", 8080),
    cpus: number(env, "CAPSULE_CPUS", 2),
    memoryGiB: number(env, "CAPSULE_MEMORY_GIB", 2),
    host: env.CAPSULE_HOST || "127.0.0.1",
    port: number(env, "CAPSULE_PORT", 8787),
    consoleOrigins: (env.CAPSULE_CONSOLE_ORIGIN || "http://localhost:5173").split(",").map((o) => o.trim().replace(/\/$/, "")),
    sourceAfterCapture: after,
    healthTimeoutSec: number(env, "CAPSULE_HEALTH_TIMEOUT_SEC", 60),
    restartCmd: env.CAPSULE_RESTART_CMD || "ledgerly-restart",
    sweepSec: number(env, "CAPSULE_SWEEP_SEC", 60),
  };
}
