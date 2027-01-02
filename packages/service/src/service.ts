import { createHash, randomBytes } from "node:crypto";
import { posix } from "node:path";
import type { Again, BundleV1, CapsuleRecord, CapsuleStatus, NeighboursAfterFix, TimelineStep, Variation } from "@bugfork/contract";
import { REPLAY } from "@bugfork/contract";
import { verify } from "@bugfork/sdk";
import { answerOf, compare, type Answer, type AnswerCheck } from "./answer.ts";
import { invalidBundle, scrub } from "./bundle.ts";
import type { Config } from "./config.ts";
import { Controls } from "./controls.ts";
import { AGAIN, again } from "./diagnose.ts";
import { parseBody, replayRequest, seed, waitHealthy } from "./guest.ts";
import { Limiter } from "./limiter.ts";
import { grownMemory, matchEnvironment, tagged } from "./match.ts";
import { afterFix } from "./neighbours.ts";
import { notify } from "./notify.ts";
import type { VerifiedDiff } from "./pull-request.ts";
import { againText } from "./render.ts";
import { Gone, Store, type Stored } from "./store.ts";
import type { AppImage, ExecResult, Shell, Vm } from "./vm.ts";

/** What redaction took out of the requests. When the error stays away, this can be why, and nobody else would say so. */
function leftOut({ redaction }: BundleV1): string {
  const fields = redaction.dropped.filter((path) => /^(trigger|trail\[\])\.(query|body|headers)\./.test(path) && !/\.headers\.(host|connection|user-agent|accept|accept-.*|content-length|cookie|authorization)$/.test(path));
  if (!fields.length) return "";
  const names = fields.slice(0, 5).map((path) => path.slice(0, 80)).join(", ");
  return `. Redaction left out ${fields.length} field${fields.length > 1 ? "s" : ""} of the requests, which can be why: ${names}${fields.length > 5 ? " and more" : ""}`;
}

export class ServiceError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export type Purpose = "agent" | "human";
export interface VerifyStep {
  step: "restart" | "health" | "seed" | "trail" | "trigger" | "again" | "neighbours";
  ms: number;
  status?: number;
  detail?: string;
}
export interface Verification {
  /**
   * The trigger answered 2xx or 3xx, or exactly `expectStatus` when given, the original fingerprint did not come back,
   * and it is not another answer than a working copy gives, unless a person accepted that.
   */
  passed: boolean;
  reproduced: boolean;
  fingerprint?: string;
  status: number;
  /** Only when the caller named it, so that a reviewer sees the default was changed. */
  expectStatus?: number;
  /** How the answer compares with a working copy's. Left out when the request failed anyway. */
  answer?: AnswerCheck;
  /** Only when the trigger itself was right: the same request twice more, without a restart. */
  again?: Again;
  ms: number;
  steps: VerifyStep[];
  /** Other values that failed in production, sent to the fixed fork. `passed` is only about the reported one. */
  neighbours?: NeighboursAfterFix[];
}
export type StepName = TimelineStep["step"];
export interface Progress {
  start?(step: StepName): void;
  done?(step: TimelineStep): void;
}

const OUTPUT_LIMIT = 1_000_000;
const APP_DIR = "/app";
/** A fork has no network. Without this, npm and npx try the registry for over a minute before they say so. */
const OFFLINE = { npm_config_offline: "true" };
/** For the log, which holds no answers. */
const ANSWERS: Record<AnswerCheck["result"], string> = { same: ", same answer as a working copy", different: ", another answer than a working copy", "not-compared": "" };
/** How long a capsule that failed still takes repeats: a broken one must not cost a machine per error, nor swallow a bug for good. */
const FAILED_TAKES_REPEATS_MS = 10 * 60_000;
/** How long verify waits for the answer of a working copy. Other capsules can be before this one. */
const REFERENCE_WAIT_MS = 90_000;
/** After a reboot a pid can belong to another program, so an owner that did nothing for this long is taken for dead. */
const OWNER_SILENT_MS = 30 * 60_000;
const REPEATS_KEPT = 1000;
/** The pipeline step that was under way in each in-progress status. */
const UNDER_WAY: Partial<Record<CapsuleStatus, StepName>> = { building: "image", booting: "boot", seeding: "seed", replaying: "replay", reproduced: "capture" };
const brief = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 500);
const elapsed = (since: number) => Math.round(performance.now() - since);
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const due = (record: CapsuleRecord) => record.status === "expired" || Date.parse(record.expiresAt) <= Date.now();
const quietFor = ({ timeline }: CapsuleRecord) => Date.now() - Date.parse(timeline.at(-1)!.startedAt) - timeline.at(-1)!.ms;

export class BugforkService {
  readonly store: Store;
  #vm: Promise<Vm> | undefined;
  #jobs = new Map<string, Promise<unknown>>();
  #locks = new Map<string, Promise<unknown>>();
  #cleanups = new Set<Promise<unknown>>();
  #rebuilds: Limiter;
  /** In #jobs, and still waiting for a turn. */
  #queued = new Set<string>();

  #controls: Controls;
  /** Capsules whose control runs are under way or wait for their turn. */
  #controlled = new Set<string>();

  constructor(readonly config: Config, private readonly connectVm: () => Promise<Vm>) {
    this.store = new Store(config.dataDir);
    this.#controls = new Controls(
      config,
      this.store,
      () => this.vm(),
      (vm, reference, commit) => this.importImage(vm, reference, commit),
      (vm, machineId, bundle) => this.replayAll(vm, machineId, bundle, () => {}),
      (id, machineId) => this.removeDoomed(id, machineId),
    );
    this.#rebuilds = new Limiter(config.maxRebuilds);
  }

  vm(): Promise<Vm> {
    this.#vm ??= this.connectVm().catch((error) => {
      this.#vm = undefined;
      throw error;
    });
    return this.#vm;
  }

  /** Waits for background pipelines, control runs and removals, then closes the cluster connection. */
  async close(): Promise<void> {
    await this.drain();
    if (this.#vm) await (await this.#vm).close();
  }

  async drain(): Promise<void> {
    while (this.#jobs.size || this.#cleanups.size) await Promise.allSettled([...this.#jobs.values(), ...this.#cleanups]);
  }

  /** One at a time per capsule: forks, resets, removals, expiry and purge. */
  private exclusive<T>(id: string, run: () => Promise<T>): Promise<T> {
    const next = (this.#locks.get(id) ?? Promise.resolve()).then(run, run);
    const settled = next.catch(() => {}).then(() => {
      if (this.#locks.get(id) === settled) this.#locks.delete(id);
    });
    this.#locks.set(id, settled);
    return next;
  }

  // ---- ingest ----

  ingest(input: unknown, signature: string | undefined, options: { alone?: boolean } = {}): { record: CapsuleRecord; created: boolean } {
    const started = performance.now();
    const startedAt = new Date().toISOString();
    const secret = this.config.ingestSecret;
    if (!secret) throw new ServiceError(503, "BUGFORK_INGEST_SECRET is not set");
    if (!signature || !input || typeof input !== "object" || !verify({ ...(input as BundleV1), signature }, secret)) {
      throw new ServiceError(401, "bad signature");
    }
    const wrong = invalidBundle(input);
    if (wrong) throw new ServiceError(400, `invalid bundle: ${wrong}`);
    const bundle: BundleV1 = { ...(input as BundleV1), signature };
    const record: CapsuleRecord = {
      id: bundle.id,
      status: "received",
      bundle,
      timeline: [{ step: "ingest", startedAt, ms: elapsed(started), ok: true }],
      occurrences: { count: 1, firstAt: bundle.createdAt, lastAt: bundle.createdAt },
      forks: [],
      expiresAt: new Date(Date.now() + this.config.ttlDays * 86_400_000).toISOString(),
    };
    const group = this.group(bundle);
    const taken = this.store.grouping(() => {
      if (!options.alone) {
        // A retry of a delivery, also of one that was counted as a repeat.
        const known = this.store.find(bundle.id);
        if (known) return { record: known.record, created: false };
        const joined = group && this.join(group, bundle);
        if (joined) return { record: joined, created: false };
      }
      // Owned from the start: another process must not see it before its pipeline is queued and take it for abandoned.
      if (!this.store.create({ record, internal: { doomed: [], owner: { pid: process.pid }, ...(group ? { group } : {}) } })) {
        return { record: this.require(bundle.id).record, created: false };
      }
      return { record, created: true };
    });
    if (taken.created) this.store.audit({ actor: bundle.app.name, action: "ingest", capsuleId: bundle.id });
    return taken;
  }

  /** Failures with the same key share one capsule. None when no environment can be matched: the pipeline then says why. */
  private group(bundle: BundleV1): string | undefined {
    try {
      const { image, cpus, memoryMiB } = matchEnvironment(bundle, this.config);
      return JSON.stringify([bundle.app.name, bundle.app.commit, bundle.error.fingerprint, image, cpus, memoryMiB]);
    } catch {
      return undefined;
    }
  }

  private joinable(stored: Stored): boolean {
    const { record } = stored;
    if (due(record)) return false;
    if (record.status === "captured") return !!record.pointId;
    if (record.status === "failed" || record.status === "not-reproduced") return quietFor(record) < FAILED_TAKES_REPEATS_MS;
    return this.alive(stored);
  }

  /** Counts the bundle on the newest capsule that can take it and keeps only its id and subjects. */
  private join(group: string, bundle: BundleV1): CapsuleRecord | undefined {
    for (const stored of this.store.list()) {
      if (!this.joinable(stored) || (stored.internal.group ?? this.group(stored.record.bundle)) !== group) continue;
      try {
        const { record } = this.store.update(stored.record.id, ({ record, internal }) => {
          const before = record.occurrences ?? { count: 1, firstAt: record.bundle.createdAt, lastAt: record.bundle.createdAt };
          const at = (pick: typeof Math.min, other: string) =>
            Date.parse(other) === pick(Date.parse(other), Date.parse(bundle.createdAt)) ? other : bundle.createdAt;
          record.occurrences = { count: before.count + 1, firstAt: at(Math.min, before.firstAt), lastAt: at(Math.max, before.lastAt) };
          internal.repeats = [...(internal.repeats ?? []), { id: bundle.id, subjects: bundle.subjects }].slice(-REPEATS_KEPT);
        });
        this.store.audit({ actor: bundle.app.name, action: "ingest", capsuleId: record.id, detail: `repeat, ${record.occurrences!.count} so far` });
        return record;
      } catch (error) {
        if (!(error instanceof Gone)) throw error; // Purged or expired meanwhile: it takes nothing.
      }
    }
    return undefined;
  }

  // ---- reproduce ----

  /** Runs the pipeline in the background; its outcome is on the record. */
  startReproduce(id: string): void {
    void this.reproduce(id).catch((error) => console.error(`capsule ${id}: ${brief(error)}`));
  }

  async reproduce(id: string, progress: Progress = {}): Promise<CapsuleRecord> {
    const capsuleId = this.require(id).record.id;
    if (this.#jobs.has(capsuleId)) throw new ServiceError(409, "already being reproduced");
    this.store.update(capsuleId, (s) => void (s.internal.owner = { pid: process.pid }), { expired: true });
    this.#queued.add(capsuleId);
    const job = this.#rebuilds
      .run(() => {
        this.#queued.delete(capsuleId);
        return this.pipeline(capsuleId, progress);
      })
      .then((record) => {
        // Not awaited, so the capsule is ready now. Registered before the job ends, so drain() sees no gap.
        if (record.status === "captured") this.control(capsuleId, record.pointId!);
        return record;
      })
      .finally(() => {
        this.#jobs.delete(capsuleId);
        this.disown(capsuleId);
      });
    this.#jobs.set(capsuleId, job);
    return job;
  }

  /** The webhook, after the control runs so that it can name the verdict. A capsule that is gone by then is not announced. */
  private async tell(id: string): Promise<void> {
    const record = this.store.get(id)?.record;
    if (this.config.webhook && record?.status === "captured") await notify(this.config.webhook, record);
  }

  /** Control runs in the background. The capsule stays owned until they end. */
  private control(id: string, pointId: string): void {
    this.#controlled.add(id);
    this.background(this.#controls.run(id, pointId).finally(() => {
      this.#controlled.delete(id);
      this.disown(id);
    }).then(() => this.tell(id)));
  }

  // ---- after a process died ----

  /** Whether someone still works on this capsule. */
  private alive({ record, internal }: Stored): boolean {
    const pid = internal.owner?.pid;
    if (!pid) return false;
    if (pid === process.pid) return this.busy(record.id);
    try {
      process.kill(pid, 0); // Signals nothing: only asks whether the process exists.
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EPERM") return false;
    }
    return quietFor(record) < OWNER_SILENT_MS;
  }

  private busy(id: string): boolean {
    return this.#jobs.has(id) || this.#controlled.has(id);
  }

  /** Called when a job or the control runs end; the last of them gives the capsule up. */
  private disown(id: string): void {
    if (this.busy(id)) return;
    try {
      this.store.update(id, (s) => void delete s.internal.owner, { expired: true });
    } catch (error) {
      if (!(error instanceof Gone)) throw error;
    }
  }

  /** Takes over from a dead owner. Under the capsule's lock, so that of two processes only one does. */
  private claim(id: string, dead: number): boolean {
    let mine = false;
    try {
      this.store.update(id, ({ internal }) => {
        if (internal.owner?.pid !== dead) return;
        internal.owner = { pid: process.pid };
        mine = true;
      });
    } catch (error) {
      if (!(error instanceof Gone)) throw error;
    }
    return mine;
  }

  /** Picks up what a process that died left behind. Expired capsules are the sweep's. */
  async resume(): Promise<void> {
    const recoveries: Promise<unknown>[] = [];
    for (const stored of this.store.list()) {
      const { record, internal } = stored;
      const { id } = record;
      if (!internal.owner || due(record) || this.alive(stored) || !this.claim(id, internal.owner.pid)) continue;
      if (record.status === "received") {
        this.startReproduce(id);
        continue;
      }
      // A job like a pipeline: purge, expiry and drain wait for it.
      const job = this.recover(id)
        .catch((error) => console.error(`capsule ${id}: recovery: ${brief(error)}`))
        .finally(() => {
          this.#jobs.delete(id);
          this.disown(id);
        });
      this.#jobs.set(id, job);
      recoveries.push(job);
    }
    await Promise.all(recoveries);
    const vm = await this.vm();
    await vm.removeStrayNetworks();
    await vm.removeStrayImages();
  }

  private async recover(id: string): Promise<void> {
    const { record, internal } = this.store.update(id, ({ record }) => {
      const step = UNDER_WAY[record.status];
      if (!step) return;
      record.status = "failed";
      record.timeline.push({ step, startedAt: new Date().toISOString(), ms: 0, ok: false, detail: "the process running this step died" });
    });
    // A captured capsule keeps its point; its source machine is dealt with as the pipeline would have.
    const source = internal.sourceMachineId;
    if (source) await this.discardSource(id, source, record.status === "captured" ? this.config.sourceAfterCapture : "remove");
    for (const machineId of internal.doomed) await this.removeDoomed(id, machineId);
    await this.#controls.dropTracePoints(id);
    // Its control runs died with the process: they start again from the seeded point, which they remove at the end.
    if (record.status === "captured" && !(record.needs && internal.reference)) this.control(id, record.pointId!);
    else if (internal.seededPointId) await this.#controls.dropPoint(id, internal.seededPointId);
  }

  /** The image's disk for one machine. Behind it, one more disk of the image is kept, so that the next import is short. */
  private async importImage(vm: Vm, reference: string, commit: string): Promise<AppImage> {
    const image = await vm.image(reference, this.config.registryCredential);
    this.background(this.keep(vm, reference, commit));
    return image;
  }

  /** One disk per configured image, of the commit seen last. */
  private keep(vm: Vm, reference: string, commit: string): Promise<void> {
    const configured = reference.endsWith(`:${commit}`) ? reference.slice(0, -commit.length - 1) : reference;
    return vm.keepImage(configured, reference, this.config.registryCredential);
  }

  /**
   * Imports the operator's images for these commits and keeps a disk of each, so that the first capsule after a host
   * (re)start does not pay the full import (72 s for the 3.7 GB Umami image). One at a time, because the images are
   * gigabytes.
   */
  async prewarm(commits: string[]): Promise<void> {
    const { appImage, devImage, replayImages } = this.config;
    const operator = [...replayImages.values(), ...(appImage ? [appImage] : []), ...(devImage ? [devImage] : [])];
    const wanted = new Map(operator.flatMap((image) => commits.map((commit) => [tagged(image, commit), commit] as const)));
    for (const [reference, commit] of wanted) {
      const started = Date.now();
      try {
        await this.keep(await this.vm(), reference, commit);
        console.log(`prewarmed ${reference} in ${Date.now() - started} ms`);
      } catch (error) {
        console.error(`prewarm ${reference}: ${brief(error)}`);
      }
    }
  }

  private async step<T>(
    id: string,
    name: StepName,
    status: CapsuleStatus | undefined,
    progress: Progress,
    run: (note: (detail: string) => void) => Promise<T>,
  ): Promise<T> {
    if (status) this.store.update(id, (s) => void (s.record.status = status));
    progress.start?.(name);
    const startedAt = new Date().toISOString();
    const since = performance.now();
    let detail: string | undefined;
    const record = (ok: boolean) => {
      const step: TimelineStep = { step: name, startedAt, ms: elapsed(since), ok, ...(detail ? { detail } : {}) };
      this.store.update(id, (s) => void s.record.timeline.push(step));
      progress.done?.(step);
    };
    try {
      const result = await run((d) => (detail = d));
      record(true);
      return result;
    } catch (error) {
      if (!(error instanceof Gone)) {
        detail = brief(error);
        record(false);
      }
      throw error;
    }
  }

  private async pipeline(id: string, progress: Progress): Promise<CapsuleRecord> {
    const { record } = this.require(id);
    // Purged or expired while it waited for its turn: nothing is made for it.
    if (due(record)) throw new ServiceError(410, "capsule has expired");
    const { bundle } = record;
    const port = this.config.appPort;
    this.store.audit({ actor: "service", action: "reproduce", capsuleId: id });
    let vm: Vm | undefined;
    let machineId: string | undefined;
    let pointId: string | undefined;
    let seededPointId: string | undefined;
    let unused: AppImage | undefined;
    try {
      const { image, match } = await this.step(id, "image", "building", progress, async (note) => {
        const match = matchEnvironment(bundle, this.config);
        const app = bundle.environment?.app?.image;
        const why = match.services.join(", ") || (app && this.config.replayImages.has(app) ? app : "BUGFORK_APP_IMAGE");
        note(`${match.image} for ${why}`);
        vm = await this.vm();
        const image = (unused = await this.importImage(vm, match.image, bundle.app.commit));
        const arch = bundle.environment?.machine?.arch;
        if (arch) {
          // The cluster boots the image's architecture: it cannot be chosen here, only compared.
          const has = (await vm.architecture(image))?.replace("x86-64", "x64");
          if (has !== arch) (match.notes ??= []).push(has ? `Production ran on ${arch}, this VM runs on ${has}.` : `Production ran on ${arch}. This VM's architecture was not checked.`);
        }
        return { image, match };
      });
      // Known only to this machine and this run; never the ingest secret or the API token.
      const token = randomBytes(24).toString("hex");
      // The diagnosis can then give one copy the developer's memory while the request hangs.
      const grown = this.config.diagnose ? grownMemory(match.memoryMiB, this.config.devMemoryMiB) : undefined;
      await this.step(id, "boot", "booting", progress, async (note) => {
        machineId = await vm!.create({
          name: `${id}-source`,
          image,
          cpus: match.cpus,
          memoryMiB: match.memoryMiB,
          ...(grown ? { mostMemoryMiB: grown } : {}),
          env: { CAPSULE_MODE: "replay", CAPSULE_TOKEN: token, CAPSULE_CLOCK: bundle.createdAt },
          labels: { capsule: id, role: "source" },
        });
        unused = undefined; // The machine boots from it, and removing the machine removes it.
        this.store.update(id, (s) => void (s.internal.sourceMachineId = machineId!));
        await vm!.waitRunning(machineId);
        this.store.update(id, (s) => {
          s.internal.replayToken = token;
          s.record.matched = match;
        });
        note(`${machineId}, ${match.cpus} CPU, ${match.memoryMiB} MiB, egress off`);
      });
      const source = machineId!;
      await this.step(id, "seed", "seeding", progress, async (note) => {
        const health = await waitHealthy(vm!, source, port, this.config.healthTimeoutSec);
        await seed(vm!, source, port, token, bundle.state);
        const rows = Object.values(bundle.state.tables).reduce((n, t) => n + t.length, 0);
        const mismatch = health.commit && health.commit !== bundle.app.commit ? `; app says commit ${health.commit}, bundle says ${bundle.app.commit}` : "";
        note(`${rows} rows in ${Object.keys(bundle.state.tables).length} tables${mismatch}`);
      });
      // Where the "no-history" control starts. This capture makes the capsule forkable later: that is accepted,
      // because afterwards the state before the trail is gone.
      if (bundle.trail.length || this.config.diagnose) {
        await this.step(id, "control", undefined, progress, async (note) => {
          seededPointId = await vm!.capture(source, `${id}-seeded`);
          // Also when expired: the step then fails as Gone, and a point that cannot be removed stays known.
          this.store.update(id, (s) => void (s.internal.seededPointId = seededPointId!), { expired: true });
          note(`point ${seededPointId} of the seeded machine, before the requests`);
        }).catch((error) => {
          // Without this point there is one control less. The failure itself can still be reproduced.
          if (error instanceof Gone) throw error;
        });
      }
      const answer = await this.step(id, "replay", "replaying", progress, async (note) => {
        const seen: string[] = [];
        const got = await this.replayAll(vm!, source, bundle, (_step, _ms, _status, detail) => seen.push(detail));
        note(seen.join(" | "));
        return got;
      });
      const observed = answer.headers[REPLAY.fingerprintHeader];
      const reproduced = observed === bundle.error.fingerprint;
      await this.step(id, "verify", undefined, progress, async (note) => {
        note(reproduced ? `same fingerprint ${observed}` : `expected ${bundle.error.fingerprint}, got ${observed ?? "none"} (HTTP ${answer.status})${leftOut(bundle)}`);
        this.store.update(id, (s) => {
          s.record.status = reproduced ? "reproduced" : "not-reproduced";
          if (observed) s.record.reproducedFingerprint = observed;
        });
      });
      if (!reproduced) {
        await this.discardSource(id, source, "remove");
        if (seededPointId) await this.#controls.dropPoint(id, seededPointId);
      } else {
        await this.step(id, "capture", undefined, progress, async (note) => {
          // Forks are compared with this commit, so that commits made inside them are part of their diff.
          const head = await vm!.exec(source, ["sh", "-c", `git -c safe.directory=${APP_DIR} -C ${APP_DIR} rev-parse HEAD`]).then((ran) => ran.stdout.trim(), () => "");
          if (/^[0-9a-f]{40,64}$/.test(head)) this.store.update(id, (s) => void (s.internal.baseCommit = head));
          pointId = await vm!.capture(source, id);
          this.store.update(id, (s) => {
            s.record.pointId = pointId!;
            s.record.status = "captured";
          });
          note(pointId);
        });
        await this.discardSource(id, source, this.config.sourceAfterCapture);
      }
      return this.require(id).record;
    } catch (error) {
      if (seededPointId) await this.#controls.dropPoint(id, seededPointId);
      if (unused) await vm!.discardImage(unused).catch((e) => console.error(`capsule ${id}: image disk left: ${brief(e)}`));
      if (error instanceof Gone) {
        // Purged or expired while we worked: nothing made for it may stay.
        if (machineId) await vm!.remove(machineId);
        if (pointId) await vm!.removePoint(pointId);
        throw new ServiceError(410, error.message);
      }
      this.store.update(id, (s) => void (s.record.status = "failed"));
      if (machineId) await this.discardSource(id, machineId, "remove");
      throw error;
    }
  }

  /** The trail in order, then the trigger. Answers the trigger's response. */
  private async replayAll(
    vm: Vm,
    machineId: string,
    bundle: BundleV1,
    each: (step: "trail" | "trigger", ms: number, status: number, detail: string) => void,
  ) {
    const one = async (step: "trail" | "trigger", request: BundleV1["trigger"]) => {
      const since = performance.now();
      const got = await replayRequest(vm, machineId, this.config.appPort, step, request);
      const prod = step === "trail" && request.status && request.status !== got.status ? ` (prod ${request.status})` : "";
      each(step, elapsed(since), got.status, `${request.method} ${request.path} ${got.status}${prod}`);
      return got;
    };
    for (const request of bundle.trail) await one("trail", request);
    return one("trigger", bundle.trigger);
  }

  private async discardSource(id: string, machineId: string, what: Config["sourceAfterCapture"]): Promise<void> {
    if (what === "keep") return;
    try {
      const vm = await this.vm();
      if (what === "stop") return await vm.stop(machineId);
      await vm.remove(machineId);
      this.store.update(id, (s) => void delete s.internal.sourceMachineId);
    } catch (error) {
      // The handle stays on the record: expiry and purge remove it later.
      console.error(`capsule ${id}: could not ${what} ${machineId}: ${brief(error)}`);
    }
  }

  // ---- read ----

  /** Also by a repeat's id. Whatever follows must use the record's own id, not this one. */
  require(id: string): Stored {
    const stored = this.store.find(id);
    if (!stored) throw new ServiceError(404, "no such capsule");
    return stored;
  }

  list(): CapsuleRecord[] {
    return this.store.list().map((s) => s.record);
  }

  show(id: string): CapsuleRecord {
    return this.require(id).record;
  }

  // ---- forks ----

  private forkable(id: string): Stored {
    const stored = this.require(id);
    const { record } = stored;
    if (record.status === "expired" || Date.parse(record.expiresAt) <= Date.now()) throw new ServiceError(410, "capsule has expired");
    if (!record.pointId) throw new ServiceError(409, `capsule has no point to fork (status ${record.status})`);
    return stored;
  }

  /** Makes a fork and records it. Must run under the capsule's lock. */
  private async spawnFork(id: string, purpose: Purpose, by: string, step: "fork" | "reset", since = performance.now()) {
    const pointId = this.forkable(id).record.pointId!;
    const startedAt = new Date().toISOString();
    const vm = await this.vm();
    const machineId = await vm.fork(pointId, `${id}-${purpose}-${randomBytes(3).toString("hex")}`);
    const ms = elapsed(since);
    try {
      this.store.update(id, (s) => {
        s.record.forks.push({ machineId, createdAt: startedAt, by, purpose });
        s.record.timeline.push({ step, startedAt, ms, ok: true, detail: machineId });
      });
    } catch (error) {
      await vm.remove(machineId);
      throw error;
    }
    return { machineId, ms };
  }

  async fork(given: string, purpose: Purpose, by: string): Promise<{ machineId: string; ms: number }> {
    const { id } = this.require(given).record;
    return this.exclusive(id, async () => {
      const made = await this.spawnFork(id, purpose, by, "fork");
      this.store.audit({ actor: by, action: "fork", capsuleId: id, detail: `${purpose} ${made.machineId} ${made.ms}ms` });
      return made;
    });
  }

  /** The capsule a fork belongs to. Only recorded forks can be acted on. */
  owner(machineId: string) {
    for (const { record } of this.store.list()) {
      const fork = record.forks.find((f) => f.machineId === machineId);
      if (fork && record.status !== "expired" && Date.parse(record.expiresAt) > Date.now()) return { record, fork };
    }
    throw new ServiceError(404, "no such fork");
  }

  async exec(machineId: string, argv: string[], timeoutSec?: number, actor?: string): Promise<ExecResult> {
    const { record, fork } = this.owner(machineId);
    this.store.audit({ actor: actor ?? fork.by, action: "exec", capsuleId: record.id, detail: `${machineId} ${argv.join(" ").slice(0, 200)}` });
    const limit = Math.min(timeoutSec ?? 60, 600);
    const vm = await this.vm();
    const since = performance.now();
    const ran = await vm.exec(machineId, argv, { cwd: APP_DIR, env: OFFLINE, timeoutSec: limit });
    // The cluster stops the command but does not say so.
    const stopped = ran.code !== 0 && elapsed(since) >= limit * 1000 ? `\n[stopped after ${limit} s]` : "";
    return { code: ran.code, stdout: ran.stdout.slice(0, OUTPUT_LIMIT), stderr: ran.stderr.slice(0, OUTPUT_LIMIT) + stopped };
  }

  async read(machineId: string, path: string, actor?: string): Promise<{ content: string }> {
    const { record, fork } = this.owner(machineId);
    const full = posix.resolve(APP_DIR, path);
    this.store.audit({ actor: actor ?? fork.by, action: "exec", capsuleId: record.id, detail: `${machineId} read ${full}` });
    return { content: await (await this.vm()).readFile(machineId, full) };
  }

  async write(machineId: string, path: string, content: string, actor?: string): Promise<{ ok: true }> {
    const { record, fork } = this.owner(machineId);
    const full = posix.resolve(APP_DIR, path);
    this.store.audit({ actor: actor ?? fork.by, action: "write", capsuleId: record.id, detail: `${machineId} ${full}` });
    const vm = await this.vm();
    try {
      await vm.writeFile(machineId, full, content);
    } catch (error) {
      // A new file in a new directory.
      if ((await vm.exec(machineId, ["mkdir", "-p", posix.dirname(full)])).code !== 0) throw error;
      await vm.writeFile(machineId, full, content);
    }
    return { ok: true };
  }

  async replay(machineId: string, actor?: string): Promise<{ status: number; fingerprint?: string; reproduced: boolean; body: unknown }> {
    const { record, fork } = this.owner(machineId);
    const got = await replayRequest(await this.vm(), machineId, this.config.appPort, "trigger", record.bundle.trigger);
    const fingerprint = got.headers[REPLAY.fingerprintHeader];
    const reproduced = fingerprint === record.bundle.error.fingerprint;
    this.store.audit({ actor: actor ?? fork.by, action: "exec", capsuleId: record.id, detail: `${machineId} replay ${got.status} reproduced=${reproduced}` });
    return { status: got.status, ...(fingerprint ? { fingerprint } : {}), reproduced, body: parseBody(got.body) };
  }

  /**
   * The real check of a fix: restarts the app in the fork so that it runs the code on disk, seeds the captured state
   * again and replays the whole trail and the trigger. It changes the fork's database and memory.
   */
  verify(machineId: string, actor?: string, expectStatus?: number, acceptAnswer = false): Promise<Verification> {
    // A 4xx is no fix unless the caller says it is the right answer: rejecting the customer also loses the error.
    if (expectStatus !== undefined && !(Number.isInteger(expectStatus) && expectStatus >= 200 && expectStatus <= 499)) {
      throw new ServiceError(400, "expectStatus must be an integer from 200 to 499");
    }
    const expected = expectStatus === undefined ? "" : ` (expected ${expectStatus})`;
    this.owner(machineId);
    // Locked by machine: two checks of one fork must not interleave, and other forks need not wait.
    return this.exclusive(machineId, async () => {
      const { record, fork } = this.owner(machineId);
      const token = this.require(record.id).internal.replayToken;
      if (!token) throw new ServiceError(409, "this capsule has no replay token: reproduce it again");
      const vm = await this.vm();
      const startedAt = new Date().toISOString();
      const since = performance.now();
      const steps: VerifyStep[] = [];
      const timed = async <T>(step: VerifyStep["step"], run: () => Promise<T>): Promise<T> => {
        const from = performance.now();
        try {
          const result = await run();
          steps.push({ step, ms: elapsed(from) });
          return result;
        } catch (error) {
          throw new ServiceError(502, `${step} failed: ${brief(error)}`);
        }
      };
      let outcome = "did not finish";
      let passed = false;
      // What passed before says nothing about what is on disk now.
      this.store.update(record.id, (s) => void delete s.internal.verified?.[machineId]);
      // A diff that cannot be taken only means that no pull request can be made of this run.
      const current = () => this.patchOf(record.id, machineId).catch(() => "");
      const tested = await current();
      try {
        await timed("restart", async () => {
          const ran = await vm.exec(machineId, ["sh", "-c", this.config.restartCmd], { cwd: APP_DIR, timeoutSec: this.config.healthTimeoutSec });
          if (ran.code !== 0) throw new Error(`exit ${ran.code}: ${(ran.stderr || ran.stdout).slice(-400)}`);
        });
        await timed("health", () => waitHealthy(vm, machineId, this.config.appPort, this.config.healthTimeoutSec));
        await timed("seed", () => seed(vm, machineId, this.config.appPort, token, record.bundle.state));
        const got = await this.replayAll(vm, machineId, record.bundle, (step, ms, status, detail) => steps.push({ step, ms, status, detail }));
        const fingerprint = got.headers[REPLAY.fingerprintHeader];
        const reproduced = fingerprint === record.bundle.error.fingerprint;
        const answered = (status: number) => (expectStatus === undefined ? status >= 200 && status < 400 : status === expectStatus);
        passed = answered(got.status) && !reproduced;
        const answer = passed ? await this.checkAnswer(record.id, answerOf(got), expectStatus) : undefined;
        if (answer?.result === "different") {
          if (acceptAnswer) {
            answer.accepted = true;
            answer.message += ` Accepted with --accept-answer by ${actor ?? fork.by}.`;
          } else {
            passed = false;
            answer.message += ` If this answer is right too, a person can accept it: bugfork verify ${machineId} --accept-answer`;
          }
        }
        // A fix can work for one request and leave something behind that breaks the next. Another answer is not
        // held against it: what was made once may rightly be refused the second time.
        const asked = passed ? await this.askAgain(vm, machineId, record.bundle, steps) : undefined;
        // No answer at all: the app went down, or hangs.
        if (asked?.errorOn || asked?.statuses.includes(0)) passed = false;
        const needs = !expected && !reproduced && got.status >= 400 && got.status < 500 ? ", needs 2xx or 3xx" : "";
        outcome = `${passed ? "passed" : "failed"}, HTTP ${got.status}${expected}${reproduced ? ", same error" : needs}${answer ? ANSWERS[answer.result] + (answer.accepted ? ", accepted" : "") : ""}${asked ? `, ${againText(asked)}` : ""}`;
        let neighbours: NeighboursAfterFix[] = [];
        const others = (record.neighbours ?? []).filter((n) => n.affected.length > 1);
        if (passed && others.length) {
          const from = performance.now();
          // An extra: when it cannot run, the check of the reported value still stands.
          const detail = await afterFix(vm, machineId, this.config.appPort, record.bundle.trigger, others, answered).then((found) => {
            neighbours = found;
            return found.map((n) => `${n.stillFail.length} of ${n.tested} affected values still fail (${n.kind}${n.tested < n.affected ? `, ${n.affected - n.tested} not sent` : ""})`).join(", ");
          }, (error) => `not checked: ${brief(error)}`);
          steps.push({ step: "neighbours", ms: elapsed(from), detail });
          outcome += `; ${detail}`;
        }
        const result = {
          passed,
          reproduced: reproduced || !!asked?.errorOn,
          ...(fingerprint ? { fingerprint } : {}),
          status: got.status,
          ...(expectStatus === undefined ? {} : { expectStatus }),
          ...(answer ? { answer } : {}),
          ...(asked ? { again: asked } : {}),
          ms: elapsed(since),
          steps,
          ...(neighbours.length ? { neighbours } : {}),
        };
        const still = neighbours.flatMap((n) => n.stillFail);
        // Only the diff that was on disk for the whole run has been checked.
        if (passed && tested && tested === (await current())) {
          this.store.update(record.id, (s) => {
            if (!s.record.forks.some((f) => f.machineId === machineId)) return;
            (s.internal.verified ??= {})[machineId] = { sha256: sha256(tested), at: new Date().toISOString(), status: got.status, ...(expectStatus === undefined ? {} : { expectStatus }), answer: answer!.result,
              ...(still.length ? { stillFail: still } : {}) };
          });
        }
        return result;
      } catch (error) {
        outcome = `${brief(error)}${expected}`;
        throw error;
      } finally {
        this.store.audit({ actor: actor ?? fork.by, action: "exec", capsuleId: record.id, detail: `verify ${machineId} ${outcome}` });
        this.store.update(record.id, (s) =>
          void s.record.timeline.push({ step: "verify", startedAt, ms: elapsed(since), ok: passed, detail: `fix check in ${machineId}: ${outcome}` }));
      }
    });
  }

  /** Waits until it is known what a working copy answers, also when another process is asking it. Until then no fix passes. */
  private async referenceOf(id: string): Promise<Stored> {
    for (const until = Date.now() + REFERENCE_WAIT_MS; ; await new Promise((later) => setTimeout(later, 250))) {
      const stored = this.store.get(id);
      if (!stored) throw new Gone(id);
      if (stored.internal.reference || !this.alive(stored)) return stored;
      if (Date.now() >= until) throw new ServiceError(409, "the request works now, but it is not known yet what the right answer is: run verify again in a minute");
    }
  }

  private async checkAnswer(id: string, got: Answer, expectStatus?: number): Promise<AnswerCheck> {
    const stored = await this.referenceOf(id);
    const { internal } = stored;
    const working = internal.reference?.answers?.[0].status;
    if (expectStatus !== undefined && working !== undefined && working !== expectStatus) {
      return compare({ from: internal.reference!.from, why: `verify was told to expect HTTP ${expectStatus}, and the working copy answers HTTP ${working}` }, got);
    }
    const why = internal.owner ? "the control runs were interrupted" : undefined;
    return compare(internal.reference ?? (why ? { from: "no-history", why } : undefined), got);
  }

  private async askAgain(vm: Vm, machineId: string, bundle: BundleV1, steps: VerifyStep[]): Promise<Again> {
    const since = performance.now();
    const answers: { status: number; fingerprint?: string }[] = [];
    for (let n = 2; n < 2 + AGAIN; n++) {
      const from = performance.now();
      const { method, path } = bundle.trigger;
      const got = await replayRequest(vm, machineId, this.config.appPort, "trigger", bundle.trigger)
        .catch((error) => ({ status: 0, headers: {} as Record<string, string>, why: brief(error) }));
      answers.push({ status: got.status, fingerprint: got.headers[REPLAY.fingerprintHeader] });
      steps.push({ step: "again", ms: elapsed(from), status: got.status, detail: `request ${n}: ${method} ${path} ${"why" in got ? got.why : got.status}` });
    }
    return again(answers, bundle.error.fingerprint, elapsed(since));
  }

  /** Applies a patch, such as a diff taken before a reset, to the fork's /app. */
  async apply(machineId: string, patch: string, actor?: string): Promise<{ ok: true }> {
    const { record, fork } = this.owner(machineId);
    this.store.audit({ actor: actor ?? fork.by, action: "write", capsuleId: record.id, detail: `${machineId} apply patch (${patch.length} chars)` });
    if (!patch.trim()) return { ok: true };
    const vm = await this.vm();
    const ran = await vm.exec(machineId, ["git", "-c", `safe.directory=${APP_DIR}`, "-C", APP_DIR, "apply", "--whitespace=nowarn", "-"], {
      input: patch.endsWith("\n") ? patch : `${patch}\n`,
    });
    if (ran.code !== 0) throw new ServiceError(409, `the patch does not apply: ${ran.stderr.slice(0, 500)}`);
    return { ok: true };
  }

  async diff(machineId: string, actor?: string): Promise<{ patch: string }> {
    const { record, fork } = this.owner(machineId);
    this.store.audit({ actor: actor ?? fork.by, action: "exec", capsuleId: record.id, detail: `${machineId} diff` });
    return { patch: await this.patchOf(record.id, machineId) };
  }

  /** The changes to /app since the point was taken: committed, staged and new files too. */
  private async patchOf(id: string, machineId: string): Promise<string> {
    const git = `git -c safe.directory=${APP_DIR} -C ${APP_DIR}`;
    // --intent-to-add makes new files part of the diff.
    const script = `${git} add --intent-to-add . && ${git} diff ${this.require(id).internal.baseCommit ?? "HEAD"} --binary --no-renames --no-ext-diff --no-textconv`;
    const ran = await (await this.vm()).exec(machineId, ["sh", "-c", script]);
    if (ran.code !== 0) throw new ServiceError(502, `git diff failed: ${ran.stderr.slice(0, 300)}`);
    return ran.stdout;
  }

  /** The change in this fork on other sizes of the machine and on the operator's other images, each in a new machine. */
  async elsewhere(machineId: string, actor?: string): Promise<Variation[]> {
    const { record, fork } = this.owner(machineId);
    this.store.audit({ actor: actor ?? fork.by, action: "exec", capsuleId: record.id, detail: `${machineId} elsewhere` });
    return this.#controls.everywhere(record.id, record.bundle, record.matched!, await this.patchOf(record.id, machineId));
  }

  /** The fork's diff, only while it is the one that passed verify. */
  verifiedDiff(machineId: string, actor?: string): Promise<VerifiedDiff> {
    this.owner(machineId);
    // Under verify's lock, so that a run in progress is waited for.
    return this.exclusive(machineId, async () => {
      const { record, fork } = this.owner(machineId);
      this.store.audit({ actor: actor ?? fork.by, action: "exec", capsuleId: record.id, detail: `${machineId} verified-diff` });
      const verified = this.require(record.id).internal.verified?.[machineId];
      if (!verified) throw new ServiceError(409, "this fork has no changes that passed its last verify: run verify");
      const patch = await this.patchOf(record.id, machineId);
      if (sha256(patch) !== verified.sha256) throw new ServiceError(409, "the fork changed after verify passed: run verify again");
      return { machineId, patch, verifiedAt: verified.at, status: verified.status, answer: verified.answer, ...(verified.stillFail ? { stillFail: verified.stillFail } : {}), ...(verified.expectStatus ? { expectStatus: verified.expectStatus } : {}) };
    });
  }

  /** A new fork from the same point; `ms` is the time until the new one runs. The old one is removed behind it. */
  reset(machineId: string, actor?: string): Promise<{ machineId: string; ms: number }> {
    const since = performance.now();
    const { record } = this.owner(machineId);
    return this.exclusive(record.id, async () => {
      const { fork } = this.owner(machineId);
      const made = await this.spawnFork(record.id, fork.purpose, fork.by, "reset", since);
      this.doom(record.id, machineId);
      this.background(this.removeDoomed(record.id, machineId));
      this.store.audit({ actor: actor ?? fork.by, action: "reset", capsuleId: record.id, detail: `${machineId} -> ${made.machineId} ${made.ms}ms` });
      return made;
    });
  }

  private doom(id: string, machineId: string): void {
    this.store.update(id, (s) => {
      s.record.forks = s.record.forks.filter((f) => f.machineId !== machineId);
      s.internal.doomed.push(machineId);
      delete s.internal.verified?.[machineId];
    });
  }

  private background(work: Promise<unknown>): void {
    const tracked = work.catch((error) => console.error(`cleanup: ${brief(error)}`)).finally(() => this.#cleanups.delete(tracked));
    this.#cleanups.add(tracked);
  }

  private async removeDoomed(id: string, machineId: string): Promise<void> {
    await (await this.vm()).remove(machineId);
    try {
      this.store.update(id, (s) => void (s.internal.doomed = s.internal.doomed.filter((m) => m !== machineId)), { expired: true });
    } catch (error) {
      if (!(error instanceof Gone)) throw error;
    }
  }

  remove(machineId: string, actor?: string): Promise<{ ok: true }> {
    const { record } = this.owner(machineId);
    return this.exclusive(record.id, async () => {
      const { fork } = this.owner(machineId);
      this.doom(record.id, machineId);
      this.store.audit({ actor: actor ?? fork.by, action: "purge", capsuleId: record.id, detail: `delete fork ${machineId}` });
      await this.removeDoomed(record.id, machineId);
      return { ok: true as const };
    });
  }

  async shell(machineId: string, size: { columns: number; rows: number }, actor: string): Promise<Shell> {
    const { record } = this.owner(machineId);
    this.store.audit({ actor, action: "open", capsuleId: record.id, detail: `shell ${machineId}` });
    return (await this.vm()).shell(machineId, size);
  }

  // ---- data lifecycle ----

  /** Removes every machine and the point of a capsule. Answers what could not be removed; handles that went are forgotten. */
  private async destroy(id: string): Promise<string[]> {
    // A queued pipeline has made nothing and will find the capsule gone: no need to wait for its turn.
    if (!this.#queued.has(id)) await this.#jobs.get(id)?.catch(() => {});
    const controls = this.#controls.running(id);
    if (controls) {
      // Their machines go first, so that they fail at the next command and do not run to their end.
      const machines = this.store.get(id)?.internal.doomed ?? [];
      await this.vm().then((vm) => Promise.allSettled(machines.map((m) => vm.remove(m)))).catch(() => {});
      await controls.catch(() => {});
    }
    const stored = this.store.get(id);
    if (!stored) return [];
    const { record, internal } = stored;
    const machines = [...record.forks.map((f) => f.machineId), ...internal.doomed, ...(internal.sourceMachineId ? [internal.sourceMachineId] : [])];
    const points = [record.pointId, internal.seededPointId, ...(internal.tracePoints ?? [])].filter((p) => p !== undefined);
    if (!machines.length && !points.length) return [];
    const failures: string[] = [];
    const removed = new Set<string>();
    try {
      const vm = await this.vm();
      for (const machine of machines) {
        await vm.remove(machine).then(() => removed.add(machine), (error) => failures.push(`${machine}: ${brief(error)}`));
      }
      for (const point of points) {
        await vm.removePoint(point).then(() => removed.add(point), (error) => failures.push(`${point}: ${brief(error)}`));
      }
    } catch (error) {
      failures.push(brief(error));
    }
    this.store.update(id, (s) => {
      s.record.forks = s.record.forks.filter((f) => !removed.has(f.machineId));
      s.internal.doomed = s.internal.doomed.filter((m) => !removed.has(m));
      if (s.internal.sourceMachineId && removed.has(s.internal.sourceMachineId)) delete s.internal.sourceMachineId;
      if (s.record.pointId && removed.has(s.record.pointId)) delete s.record.pointId;
      if (s.internal.seededPointId && removed.has(s.internal.seededPointId)) delete s.internal.seededPointId;
      if (s.internal.tracePoints) s.internal.tracePoints = s.internal.tracePoints.filter((p) => !removed.has(p));
    }, { expired: true });
    return failures;
  }

  /** Expires every capsule past its TTL. What cannot be removed from the cluster is tried again on the next sweep. */
  async sweep(now = Date.now()): Promise<{ expired: string[]; failed: { id: string; error: string }[] }> {
    const expired: string[] = [];
    const failed: { id: string; error: string }[] = [];
    for (const { record, internal } of this.store.list()) {
      const due = Date.parse(record.expiresAt) <= now;
      const leftovers = record.pointId || record.forks.length || internal.sourceMachineId || internal.doomed.length || internal.seededPointId || internal.tracePoints?.length;
      if (!due || (record.status === "expired" && !leftovers)) continue;
      await this.exclusive(record.id, async () => {
        // The data goes first, whatever the cluster answers.
        this.store.update(record.id, (s) => {
          scrub(s.record);
          delete s.internal.replayToken;
          delete s.internal.verified;
          delete s.internal.reference;
          delete s.internal.repeats;
          delete s.internal.group;
        }, { expired: true });
        const failures = await this.destroy(record.id);
        this.store.audit({ actor: "sweeper", action: "expire", capsuleId: record.id, ...(failures.length ? { detail: `left: ${failures.join("; ")}` } : {}) });
        if (failures.length) failed.push({ id: record.id, error: failures.join("; ") });
        else expired.push(record.id);
      });
    }
    return { expired, failed };
  }

  /** Erases one capsule: its machines, its point and its file. */
  private erase(id: string, actor: string): Promise<string[]> {
    return this.exclusive(id, async () => {
      // Expired at once, so nothing new is made from it while it is being removed.
      this.store.update(id, (s) => {
        s.record.expiresAt = new Date().toISOString();
        scrub(s.record, true);
        delete s.internal.replayToken;
        delete s.internal.verified;
        delete s.internal.reference;
        delete s.internal.repeats;
        delete s.internal.group;
      }, { expired: true });
      const failures = await this.destroy(id);
      if (!failures.length) this.store.delete(id);
      this.store.audit({ actor, action: "purge", capsuleId: id, ...(failures.length ? { detail: `left: ${failures.join("; ")}` } : {}) });
      return failures;
    });
  }

  /**
   * GDPR erasure: every capsule whose bundle names this hashed subject. A capsule that only counted this subject's
   * failure as a repeat stays: it holds nothing of theirs but that entry.
   */
  async purge(subject: string, actor = "cli"): Promise<{ purged: string[]; failed: { id: string; error: string }[]; unlinked?: string[] }> {
    const purged: string[] = [];
    const failed: { id: string; error: string }[] = [];
    for (const { record } of this.store.list()) {
      if (!record.bundle.subjects.includes(subject)) continue;
      const failures = await this.erase(record.id, actor);
      if (failures.length) failed.push({ id: record.id, error: failures.join("; ") });
      else purged.push(record.id);
    }
    const unlinked = this.unlink(subject, actor);
    return { purged, failed, ...(unlinked.length ? { unlinked } : {}) };
  }

  /** Forgets the repeats that name this subject. Their counts stay: a number names nobody. */
  private unlink(subject: string, actor: string): string[] {
    const names = (repeat: { subjects: string[] }) => repeat.subjects.includes(subject);
    // No repeat may arrive between reading the capsules and rewriting them.
    return this.store.grouping(() =>
      this.store.list().flatMap(({ record: { id }, internal }) => {
        if (!internal.repeats?.some(names)) return [];
        try {
          this.store.update(id, (s) => void (s.internal.repeats = s.internal.repeats?.filter((r) => !names(r))), { expired: true });
        } catch (error) {
          if (error instanceof Gone) return [];
          throw error;
        }
        this.store.audit({ actor, action: "purge", capsuleId: id, detail: "repeats unlinked" });
        return [id];
      }));
  }

  /** Removes a stored capsule entirely, so that the same bundle can be reproduced again. */
  async discard(id: string, actor = "cli"): Promise<void> {
    const failures = await this.erase(id, actor);
    if (failures.length) throw new Error(`could not remove the old capsule: ${failures.join("; ")}`);
  }
}
