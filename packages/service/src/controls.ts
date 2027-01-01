// What a reproduced failure needs. Two control runs take something away and look for the same error again:
// "dev-environment" keeps the history and replaces the environment with the developer's, "no-history" keeps the
// environment and replaces the history with nothing but the seeded state.
import { randomBytes } from "node:crypto";
import { REPLAY, type BundleV1, type CapsuleRecord } from "@bugfork/contract";
import { answerOf, tooLarge, type Answer, type Reference } from "./answer.ts";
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
/** The control whose request worked. The developer's had the whole history, so it comes first. */
const working = (controls: Control[]) => (["dev-environment", "no-history"] as const).find((name) => controls.some((c) => c.name === name && absent(c)));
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
  /** The developer's machine before the requests, for the second answer and the diagnosis that follow. */
  #developerPoints = new Map<string, { pointId: string; token: string }>();
  /** Until it is known what a working copy answers. */
  #answering = new Map<string, { known: Promise<void>; done: () => void }>();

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
      let done = () => {};
      this.#answering.set(id, { known: new Promise((resolve) => (done = resolve)), done });
      const job = this.both(id, pointId);
      this.#running.set(id, job);
      await job.finally(() => {
        this.#running.delete(id);
        done();
        this.#answering.delete(id);
        this.#developerPoints.delete(id);
      });
    });
  }

  /** Only controls that have started: one still waiting its turn finds the capsule gone and makes nothing. */
  running(id: string): Promise<void> | undefined {
    return this.#running.get(id);
  }

  /** Waits for the answer of a working copy, when this process is asking for it. */
  async answered(id: string): Promise<void> {
    await this.#answering.get(id)?.known;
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
    const answers = new Map<Control["name"], Answer>();
    const noted = (name: Control["name"]) => (got: GuestResponse) => (answers.set(name, answerOf(got)), got);
    const dev = this.developer(bundle, matched!);
    if (dev) {
      const where = `on ${dev.image}, ${dev.cpus} CPUs, ${dev.memoryMiB} MiB`;
      runs.push(this.one(id, bundle, "dev-environment", where, (keep) => this.onDeveloper(id, bundle, dev, keep).then(noted("dev-environment"))));
    }
    if (seeded && bundle.trail.length) {
      runs.push(this.one(id, bundle, "no-history", "without the earlier requests", async (keep) => {
        const vm = await this.connect();
        const machineId = await vm.fork(seeded, `${id}-control-${randomBytes(3).toString("hex")}`, { capsule: id, role: "control" });
        keep(machineId);
        return replayRequest(vm, machineId, this.config.appPort, "trigger", bundle.trigger).then(noted("no-history"));
      }));
    }
    try {
      const controls = (await Promise.all(runs)).filter((c) => c !== undefined);
      // No finished control says nothing, so nothing is claimed.
      if (controls.length) this.store.update(id, (s) => void (s.record.needs = { verdict: verdict(controls), controls }));
      await this.reference(id, bundle, working(controls), seeded, answers);
      this.#answering.get(id)?.done();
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

  /** Writes a fork down, so that it is removed whatever happens. */
  private async spawn(id: string, pointId: string, role: string): Promise<string> {
    const machineId = await (await this.connect()).fork(pointId, `${id}-${role}-${randomBytes(3).toString("hex")}`, { capsule: id, role });
    const { record } = this.store.update(id, (s) => void s.internal.doomed.push(machineId), { expired: true });
    if (record.status === "expired") throw new Gone(id);
    return machineId;
  }

  /**
   * Asks a second fork of the working copy, and keeps both answers for verify. That fork goes through what a fix goes
   * through: the requests, a restart, the seed and the requests again. So an id that counts on, and whatever a new
   * process makes up, differs here too and is not held against a fix.
   */
  private async reference(id: string, bundle: BundleV1, name: Control["name"] | undefined, seeded: string | undefined, answers: Map<Control["name"], Answer>): Promise<void> {
    const developer = this.#developerPoints.get(id);
    const from = name === "dev-environment" ? developer : { pointId: seeded, token: this.store.get(id)?.internal.replayToken };
    const keep = (reference: Omit<Reference, "from">) => void this.store.update(id, (s) => void (s.internal.reference = { from: name ?? "no-history", ...reference }));
    const first = name && answers.get(name);
    if (!name || !first) return keep({ why: "no control run answered this request without the error" });
    const startedAt = new Date().toISOString();
    const since = performance.now();
    let why: string | undefined, machineId: string | undefined;
    try {
      if (!from?.pointId || !from.token) throw new Error("the working copy could not be saved");
      const vm = await this.connect();
      machineId = await this.spawn(id, from.pointId, "control");
      const asked = name === "no-history" ? { ...bundle, trail: [] } : bundle;
      await this.walk(vm, machineId, asked);
      const ran = await vm.exec(machineId, ["sh", "-c", this.config.restartCmd], { cwd: "/app", timeoutSec: this.config.healthTimeoutSec });
      if (ran.code !== 0) throw new Error(`the working copy did not restart: exit ${ran.code}`);
      await waitHealthy(vm, machineId, this.config.appPort, this.config.healthTimeoutSec);
      await seed(vm, machineId, this.config.appPort, from.token, bundle.state);
      const second = answerOf(await this.walk(vm, machineId, asked));
      if (tooLarge(first) || tooLarge(second)) why = "it is too large";
      else keep({ answers: [first, second] });
    } catch (error) {
      if (error instanceof Gone) throw error;
      why = `the working copy could not be asked twice (${(error instanceof Error ? error.message : String(error)).slice(0, 200)})`;
    } finally {
      if (machineId) await this.removeMachine(id, machineId).catch((error) => console.error(`capsule ${id}: control machine ${machineId} left: ${error}`));
    }
    if (why) keep({ why });
    const step = { step: "control" as const, startedAt, ms: Math.round(performance.now() - since), ok: !why, detail: why ?? `asked ${name} again, for the answer a fix has to give` };
    this.store.update(id, (s) => void s.record.timeline.push(step));
  }

  async dropTracePoints(id: string): Promise<void> {
    for (const pointId of this.store.get(id)?.internal.tracePoints ?? []) {
      try {
        await (await this.connect()).removePoint(pointId);
        this.store.update(id, ({ internal }) => {
          const left = internal.tracePoints?.filter((p) => p !== pointId);
          if (left?.length) internal.tracePoints = left;
          else delete internal.tracePoints;
        }, { expired: true });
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
      const name = working(developer ? controls : controls.filter((c) => c.name !== "dev-environment"));
      const copy = name && { name, ...(name === "dev-environment" ? { pointId: developer!.pointId, trail: bundle.trail } : { pointId: seeded, trail: [] }) };
      const failing: Start = { pointId: seeded, trail: bundle.trail };
      const memoryMiB = this.store.get(id)?.record.matched?.memoryMiB;
      const more = memoryMiB && grownMemory(memoryMiB, this.config.devMemoryMiB);
      const memory = memoryMiB && more ? { from: memoryMiB, to: more } : undefined;
      const found = await diagnose({
        vm, appPort: this.config.appPort, root: "/app", ...(memory ? { memory } : {}),
        fork: (pointId) => this.spawn(id, pointId, "trace"),
        remove: (machineId) => this.removeMachine(id, machineId),
        save: (machineId) => this.savePoint(id, machineId, "paused"),
      }, bundle, failing, copy);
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
        fork: (pointId) => this.spawn(id, pointId, "trace"), remove: (machineId) => this.removeMachine(id, machineId),
      }, bundle, seeded, developer.pointId);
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
    await this.savePoint(id, machineId, "developer").then((pointId) => void this.#developerPoints.set(id, { pointId, token }), (error) => {
      if (error instanceof Gone) throw error;
    });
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
