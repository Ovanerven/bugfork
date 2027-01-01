import { resolve } from "node:path";
import { webhookFrom, type Webhook } from "./notify.ts";

export interface Config {
  dataDir: string;
  ttlDays: number;
  ingestSecret?: string;
  apiToken?: string;
  /** Replay image when no recorded image chooses one; the bundle's commit is appended as the tag when it has none. */
  appImage?: string;
  appPort: number;
  /** Recorded service or app image to the replay image that stands for it. */
  replayImages: Map<string, string>;
  /** Size of the replay machine when production's was not recorded. */
  cpus: number;
  memoryGiB: number;
  /** The developer's environment, for the control run. No image, no run. */
  devImage?: string;
  /** Size of the developer's machine where it differs from the matched one. */
  devCpus?: number;
  /** Other environments to send a reproduced failure to, by name, such as one image per Node version. */
  tryImages: Map<string, string>;
  devMemoryMiB?: number;
  /** Limits on a recorded size. */
  maxCpus: number;
  maxMemoryMiB: number;
  minMemoryMiB: number;
  host: string;
  port: number;
  consoleOrigins: string[];
  /** What happens to the machine a point was taken of. */
  sourceAfterCapture: "remove" | "stop" | "keep";
  healthTimeoutSec: number;
  /** Run inside a fork by verify: restarts the app so that it loads the code on disk. */
  restartCmd: string;
  sweepSec: number;
  /** Pipelines that may run at once in one process: a burst of different errors must not boot a machine each. */
  maxRebuilds: number;
  /** Id of a registry credential saved in the cluster, for a private app image. */
  registryCredential?: string;
  /** Look for the line and the value that cause a failure, in forks. For Node apps. */
  diagnose: boolean;
  /** Told about each captured capsule. */
  webhook?: Webhook;
}

function number(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number`);
  return value;
}

/** The cluster takes whole processors, at most 64. */
function processors(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const value = number(env, name, fallback);
  if (!Number.isInteger(value) || value > 64) throw new Error(`${name} must be a whole number from 1 to 64`);
  return value;
}

function images(name: string, raw: string | undefined): Map<string, string> {
  if (!raw) return new Map();
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    value = undefined;
  }
  const entries = value && typeof value === "object" && !Array.isArray(value) ? Object.entries(value) : undefined;
  if (!entries?.every((e): e is [string, string] => !!e[0] && typeof e[1] === "string" && !!e[1])) {
    throw new Error(`${name} must be a JSON object of image references, such as {"postgres:17.12-trixie":"10.0.0.2:5000/umami-trixie"}`);
  }
  return new Map(entries);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const after = env.BUGFORK_SOURCE_AFTER_CAPTURE || "remove";
  if (after !== "remove" && after !== "stop" && after !== "keep") {
    throw new Error("BUGFORK_SOURCE_AFTER_CAPTURE must be remove, stop or keep");
  }
  const maxMemoryMiB = number(env, "BUGFORK_MAX_MEMORY_MIB", 4096);
  const minMemoryMiB = number(env, "BUGFORK_MIN_MEMORY_MIB", 512);
  if (!Number.isInteger(minMemoryMiB) || !Number.isInteger(maxMemoryMiB) || minMemoryMiB > maxMemoryMiB) {
    throw new Error("BUGFORK_MIN_MEMORY_MIB and BUGFORK_MAX_MEMORY_MIB must be whole numbers, the minimum not above the maximum");
  }
  const webhook = webhookFrom(env);
  const devMemoryMiB = env.BUGFORK_DEV_MEMORY_MIB ? number(env, "BUGFORK_DEV_MEMORY_MIB", 0) : undefined;
  if (devMemoryMiB !== undefined && !Number.isInteger(devMemoryMiB)) throw new Error("BUGFORK_DEV_MEMORY_MIB must be a whole number");
  const maxRebuilds = number(env, "BUGFORK_MAX_REBUILDS", 2);
  if (!Number.isInteger(maxRebuilds)) throw new Error("BUGFORK_MAX_REBUILDS must be a whole number");
  return {
    ...(webhook ? { webhook } : {}),
    dataDir: resolve(env.BUGFORK_DATA_DIR || ".bugfork-data"),
    ttlDays: number(env, "BUGFORK_TTL_DAYS", 7),
    ...(env.BUGFORK_INGEST_SECRET ? { ingestSecret: env.BUGFORK_INGEST_SECRET } : {}),
    ...(env.BUGFORK_TOKEN ? { apiToken: env.BUGFORK_TOKEN } : {}),
    ...(env.BUGFORK_APP_IMAGE ? { appImage: env.BUGFORK_APP_IMAGE } : {}),
    ...(env.BUGFORK_REGISTRY_CREDENTIAL ? { registryCredential: env.BUGFORK_REGISTRY_CREDENTIAL } : {}),
    appPort: number(env, "BUGFORK_APP_PORT", 8080),
    replayImages: images("BUGFORK_REPLAY_IMAGES", env.BUGFORK_REPLAY_IMAGES),
    tryImages: images("BUGFORK_TRY_IMAGES", env.BUGFORK_TRY_IMAGES),
    cpus: processors(env, "BUGFORK_CPUS", 2),
    memoryGiB: number(env, "BUGFORK_MEMORY_GIB", 2),
    ...(env.BUGFORK_DEV_IMAGE ? { devImage: env.BUGFORK_DEV_IMAGE } : {}),
    ...(env.BUGFORK_DEV_CPUS ? { devCpus: processors(env, "BUGFORK_DEV_CPUS", 1) } : {}),
    ...(devMemoryMiB ? { devMemoryMiB } : {}),
    maxCpus: processors(env, "BUGFORK_MAX_CPUS", 4),
    maxMemoryMiB,
    minMemoryMiB,
    host: env.BUGFORK_HOST || "127.0.0.1",
    port: number(env, "BUGFORK_PORT", 8787),
    consoleOrigins: (env.BUGFORK_CONSOLE_ORIGIN || "http://localhost:5173").split(",").map((o) => o.trim().replace(/\/$/, "")),
    sourceAfterCapture: after,
    healthTimeoutSec: number(env, "BUGFORK_HEALTH_TIMEOUT_SEC", 60),
    restartCmd: env.BUGFORK_RESTART_CMD || "ledgerly-restart",
    sweepSec: number(env, "BUGFORK_SWEEP_SEC", 60),
    maxRebuilds,
    diagnose: env.BUGFORK_DIAGNOSE !== "off",
  };
}
