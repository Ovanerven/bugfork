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
  const after = env.BUGFORK_SOURCE_AFTER_CAPTURE || "remove";
  if (after !== "remove" && after !== "stop" && after !== "keep") {
    throw new Error("BUGFORK_SOURCE_AFTER_CAPTURE must be remove, stop or keep");
  }
  return {
    dataDir: resolve(env.BUGFORK_DATA_DIR || ".bugfork-data"),
    ttlDays: number(env, "BUGFORK_TTL_DAYS", 7),
    ...(env.BUGFORK_INGEST_SECRET ? { ingestSecret: env.BUGFORK_INGEST_SECRET } : {}),
    ...(env.BUGFORK_TOKEN ? { apiToken: env.BUGFORK_TOKEN } : {}),
    ...(env.BUGFORK_APP_IMAGE ? { appImage: env.BUGFORK_APP_IMAGE } : {}),
    ...(env.BUGFORK_REGISTRY_CREDENTIAL ? { registryCredential: env.BUGFORK_REGISTRY_CREDENTIAL } : {}),
    appPort: number(env, "BUGFORK_APP_PORT", 8080),
    cpus: number(env, "BUGFORK_CPUS", 2),
    memoryGiB: number(env, "BUGFORK_MEMORY_GIB", 2),
    host: env.BUGFORK_HOST || "127.0.0.1",
    port: number(env, "BUGFORK_PORT", 8787),
    consoleOrigins: (env.BUGFORK_CONSOLE_ORIGIN || "http://localhost:5173").split(",").map((o) => o.trim().replace(/\/$/, "")),
    sourceAfterCapture: after,
    healthTimeoutSec: number(env, "BUGFORK_HEALTH_TIMEOUT_SEC", 60),
    restartCmd: env.BUGFORK_RESTART_CMD || "ledgerly-restart",
    sweepSec: number(env, "BUGFORK_SWEEP_SEC", 60),
  };
}
