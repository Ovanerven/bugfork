// What a reproduced failure needs. Two control runs take something away and look for the same error again:
// "dev-environment" keeps the history and replaces the environment with the developer's, "no-history" keeps the
// environment and replaces the history with nothing but the seeded state.
import { randomBytes } from "node:crypto";
import { REPLAY, type BundleV1, type CapsuleRecord } from "@bugfork/contract";
import { diagnose, type Start } from "./diagnose.ts";
import { neighbours, valuesIn } from "./neighbours.ts";
import type { Config } from "./config.ts";
import { replayRequest, seed, waitHealthy, type GuestResponse } from "./guest.ts";
import { Limiter } from "./limiter.ts";
import { grownMemory, tagged, type Match } from "./match.ts";
import { Gone, type Store } from "./store.ts";
import type { AppImage, Vm } from "./vm.ts";

type Control = NonNullable<CapsuleRecord["needs"]>["controls"][number];

const worked = (status: number) => status >= 200 && status < 400;
/** Evidence that the failure does not appear: the request worked, by the same rule as verify. A 4xx or another server error may only mean that the app never got as far. */
const absent = (c: Control) => !c.reproduced && worked(c.status);

/**
 * "environment" when the developer's environment does not show the failure, else "history" when the failure is gone
 * without the earlier requests, else "not-isolated". When both controls are free of it the answer is "environment":
 * the developer's run had the whole history and still worked. Both results stay on the record.
 */
export function verdict(controls: Control[]): NonNullable<CapsuleRecord["needs"]>["verdict"] {
  const gone = (name: Control["name"]) => controls.some((c) => c.name === name && absent(c));
  return gone("dev-environment") ? "environment" : gone("no-history") ? "history" : "not-isolated";
}

export class Controls {
  /** One capsule at a time, so at most two control machines. */
  #turn = new Limiter(1);
  #running = new Map<string, Promise<void>>();
  /** The developer's machine before the requests, for the diagnosis that follows. */
  #developerPoints = new Map<string, string>();

  constructor(
    private readonly config: Config,
    private readonly store: Store,
    private readonly connect: () => Promise<Vm>,
    private readonly importImage: (vm: Vm, reference: string, commit: string) => Promise<AppImage>,
    /** The trail in order, then the trigger. */
    private readonly walk: (vm: Vm, machineId: string, bundle: BundleV1) => Promise<GuestResponse>,
    private readonly removeMachine: (id: string, machineId: string) => Promise<void>,
  ) {}

  run(id: string, pointId: string): Promise<void> {
    return this.#turn.run(async () => {
      const job = this.both(id, pointId);
      this.#running.set(id, job);
      await job.finally(() => {
        this.#running.delete(id);
        this.#developerPoints.delete(id);
      });
    });
  }

  /** Only controls that have started: one still waiting its turn finds the capsule gone and makes nothing. */
  running(id: string): Promise<void> | undefined {
    return this.#running.get(id);
  }

  /** Removes the point of the seeded machine. When the cluster refuses, expiry and purge try again. */
  async dropPoint(id: string, pointId: string): Promise<void> {
    try {
      await (await this.connect()).removePoint(pointId);
      this.store.update(id, (s) => void delete s.internal.seededPointId, { expired: true });
    } catch (error) {
      if (!(error instanceof Gone)) console.error(`capsule ${id}: point ${pointId} left: ${error}`);
    }
  }

  private async both(id: string, pointId: string): Promise<void> {
    const stored = this.store.get(id);
    // Purged, expired or replaced while it waited its turn.
    if (!stored || stored.record.status !== "captured" || stored.record.pointId !== pointId) return;
    const { bundle, matched } = stored.record;
    const seeded = stored.internal.seededPointId;
    const runs: Promise<Control | undefined>[] = [];
    const dev = this.developer(bundle, matched!);
    if (dev) {
      const where = `on ${dev.image}, ${dev.cpus} CPUs, ${dev.memoryMiB} MiB`;
      runs.push(this.one(id, bundle, "dev-environment", where, (keep) => this.onDeveloper(id, bundle, dev, keep)));
    }
    if (seeded && bundle.trail.length) {
      runs.push(this.one(id, bundle, "no-history", "without the earlier requests", async (keep) => {
        const vm = await this.connect();
        const machineId = await vm.fork(seeded, `${id}-control-${randomBytes(3).toString("hex")}`, { capsule: id, role: "control" });
        keep(machineId);
        return replayRequest(vm, machineId, this.config.appPort, "trigger", bundle.trigger);
      }));
    }
    try {
      const controls = (await Promise.all(runs)).filter((c) => c !== undefined);
      // No finished control says nothing, so nothing is claimed.
      if (controls.length) this.store.update(id, (s) => void (s.record.needs = { verdict: verdict(controls), controls }));
      if (this.config.diagnose && seeded) {
        await this.diagnose(id, bundle, seeded, controls);
        await this.neighbours(id, bundle, seeded, controls);
      }
    } catch (error) {
      if (!(error instanceof Gone)) throw error;
    } finally {
      if (seeded) await this.dropPoint(id, seeded);
      await this.dropTracePoints(id);
    }
  }

  /** Writes a point down before anything else can go wrong, so that it is removed whatever happens. */
  private async savePoint(id: string, machineId: string, name: string): Promise<string> {
    const pointId = await (await this.connect()).capture(machineId, `${id}-${name}`);
    const { record } = this.store.update(id, (s) => void (s.internal.tracePoints ??= []).push(pointId), { expired: true });
    if (record.status === "expired") throw new Gone(id);
    return pointId;
  }

  async dropTracePoints(id: string): Promise<void> {
    for (const pointId of this.store.get(id)?.internal.tracePoints ?? []) {
      try {
        await (await this.connect()).removePoint(pointId);
        this.store.update(id, ({ internal }) => void (internal.tracePoints = internal.tracePoints?.filter((p) => p !== pointId)), { expired: true });
      } catch (error) {
        if (!(error instanceof Gone)) console.error(`capsule ${id}: point ${pointId} left: ${error}`);
      }
    }
  }

  /** A timeline step always, a diagnosis only when there is one. Never fails the capsule. */
  private async diagnose(id: string, bundle: BundleV1, seeded: string, controls: Control[]): Promise<void> {
    const startedAt = new Date().toISOString();
    const since = performance.now();
    let detail: string, ok = false;
    try {
      const vm = await this.connect();
      const developer = this.#developerPoints.get(id);
      const without = (name: Control["name"]) => controls.some((c) => c.name === name && absent(c));
      const working = without("dev-environment") && developer
        ? { name: "dev-environment" as const, pointId: developer, trail: bundle.trail }
        : without("no-history") ? { name: "no-history" as const, pointId: seeded, trail: [] } : undefined;
      const failing: Start = { pointId: seeded, trail: bundle.trail };
      const memoryMiB = this.store.get(id)?.record.matched?.memoryMiB;
      const more = memoryMiB && grownMemory(memoryMiB, this.config.devMemoryMiB);
      const memory = memoryMiB && more ? { from: memoryMiB, to: more } : undefined;
      const found = await diagnose({
        vm, appPort: this.config.appPort, root: "/app", ...(memory ? { memory } : {}),
        fork: (pointId) => this.traceFork(id, pointId),
        remove: (machineId) => this.removeMachine(id, machineId),
        save: (machineId) => this.savePoint(id, machineId, "paused"),
      }, bundle, failing, working);
      ok = !!found && (!!found.cause || !found.incomplete);
      detail = !found ? "no error inside the app's own code was seen"
        : found.cause ? `${found.cause.variable} on ${found.cause.file}:${found.cause.line}: ${found.cause.failing} fails, ${found.cause.working} works`
        : `starts at ${found.where.file}:${found.where.line}${found.incomplete ? `; not finished: ${found.incomplete}` : ""}`;
      if (found) this.store.update(id, (s) => void (s.record.diagnosis = found));
    } catch (error) {
      if (error instanceof Gone) return;
      detail = (error instanceof Error ? error.message : String(error)).slice(0, 500);
    }
    this.store.update(id, (s) => void s.record.timeline.push({ step: "diagnose", startedAt, ms: Math.round(performance.now() - since), ok, detail }));
  }

  private async traceFork(id: string, pointId: string): Promise<string> {
    const machineId = await (await this.connect()).fork(pointId, `${id}-trace-${randomBytes(3).toString("hex")}`, { capsule: id, role: "trace" });
    const { record } = this.store.update(id, (s) => void s.internal.doomed.push(machineId), { expired: true });
    if (record.status === "expired") throw new Gone(id);
    return machineId;
  }

  /**
   * Looks for the same failure with other values. Only against the developer's environment: without the earlier
   * requests is another situation, not another customer. No step when the request has no value to change.
   */
  private async neighbours(id: string, bundle: BundleV1, seeded: string, controls: Control[]): Promise<void> {
    const developer = this.#developerPoints.get(id);
    if (!developer || !controls.some((c) => c.name === "dev-environment" && absent(c)) || !valuesIn(bundle.trigger).length) return;
    const startedAt = new Date().toISOString();
    const since = performance.now();
    let detail: string, ok = false;
    try {
      const found = await neighbours({
        vm: await this.connect(), appPort: this.config.appPort,
        fork: (pointId) => this.traceFork(id, pointId), remove: (machineId) => this.removeMachine(id, machineId),
      }, bundle, seeded, developer);
      ok = found.every((n) => !n.incomplete);
      detail = found.map((n) => n.summary).join(" ");
      this.store.update(id, (s) => void (s.record.neighbours = found));
    } catch (error) {
      if (error instanceof Gone) return;
      detail = (error instanceof Error ? error.message : String(error)).slice(0, 500);
    }
    this.store.update(id, (s) => void s.record.timeline.push({ step: "neighbours", startedAt, ms: Math.round(performance.now() - since), ok, detail }));
  }

  /** The developer's machine, or nothing when it would be the run that already reproduced. */
  private developer(bundle: BundleV1, matched: Match): Pick<Match, "image" | "cpus" | "memoryMiB"> | undefined {
    if (!this.config.devImage) return undefined;
    const image = tagged(this.config.devImage, bundle.app.commit);
    const cpus = this.config.devCpus ?? matched.cpus;
    const memoryMiB = this.config.devMemoryMiB ?? matched.memoryMiB;
    if (image === matched.image && cpus === matched.cpus && memoryMiB === matched.memoryMiB) return undefined;
    return { image, cpus, memoryMiB };
  }

  private async onDeveloper(
    id: string,
    bundle: BundleV1,
    size: Pick<Match, "image" | "cpus" | "memoryMiB">,
    keep: (machineId: string) => void,
  ): Promise<GuestResponse> {
    const { appPort, healthTimeoutSec } = this.config;
    const vm = await this.connect();
    const image = await this.importImage(vm, size.image, bundle.app.commit);
    const token = randomBytes(24).toString("hex");
    let machineId: string;
    try {
      machineId = await vm.create({
        name: `${id}-control-${randomBytes(3).toString("hex")}`,
        image,
        cpus: size.cpus,
        memoryMiB: size.memoryMiB,
        env: { CAPSULE_MODE: "replay", CAPSULE_TOKEN: token, CAPSULE_CLOCK: bundle.createdAt },
        labels: { capsule: id, role: "control" },
      });
    } catch (error) {
      await vm.discardImage(image);
      throw error;
    }
    keep(machineId);
    await vm.waitRunning(machineId);
    await waitHealthy(vm, machineId, appPort, healthTimeoutSec);
    await seed(vm, machineId, appPort, token, bundle.state);
    if (this.config.diagnose) {
      await this.savePoint(id, machineId, "developer").then((pointId) => void this.#developerPoints.set(id, pointId), (error) => {
        if (error instanceof Gone) throw error;
      });
    }
    return this.walk(vm, machineId, bundle);
  }

  /** One control run: a timeline step always, a result only when it finished. Never rejects. */
  private async one(
    id: string,
    bundle: BundleV1,
    name: Control["name"],
    where: string,
    run: (keep: (machineId: string) => void) => Promise<GuestResponse>,
  ): Promise<Control | undefined> {
    const startedAt = new Date().toISOString();
    const since = performance.now();
    let made: string | undefined;
    // Written down before anything else, so that expiry and purge can remove it whatever happens here.
    const keep = (machineId: string) => {
      made = machineId;
      const { record } = this.store.update(id, (s) => void s.internal.doomed.push(machineId), { expired: true });
      if (record.status === "expired") throw new Gone(id);
    };
    try {
      let result: Control | undefined;
      let detail: string;
      try {
        const got = await run(keep);
        const reproduced = got.headers[REPLAY.fingerprintHeader] === bundle.error.fingerprint;
        const other = !reproduced && !worked(got.status) ? " (the request did not work either: not evidence)" : "";
        detail = `HTTP ${got.status}, ${reproduced ? "" : "not "}reproduced ${where}${other}`;
        result = { name, reproduced, status: got.status, ms: Math.round(performance.now() - since), detail };
      } catch (error) {
        detail = (error instanceof Error ? error.message : String(error)).slice(0, 500);
      }
      const step = { step: "control" as const, startedAt, ms: Math.round(performance.now() - since), ok: !!result, detail: `${name}: ${detail}` };
      this.store.update(id, (s) => void s.record.timeline.push(step));
      return result;
    } catch (error) {
      if (!(error instanceof Gone)) console.error(`capsule ${id}: control ${name}: ${error}`);
      return undefined;
    } finally {
      if (made) await this.removeMachine(id, made).catch((error) => console.error(`capsule ${id}: control machine ${made} left: ${error}`));
    }
  }
}
