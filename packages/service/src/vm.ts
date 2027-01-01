// Every Virtax call the service makes is in this file. Timings and behaviour are tuned here.
import { createHash } from "node:crypto";
import { connect, MiB, type Client, type Device, type DiskId, type NetworkId, type OciImage, type OciPoint, type Process } from "virtax";

/** On a machine's network, naming the machine, so that removing the machine finds it again, also on a retry. */
const MACHINE_LABEL = "bugfork-machine";
/** Its value until the machine exists. A process that dies in between leaves a network that says so. */
const NO_MACHINE = "none-yet";
/** On a disk imported for a machine. One that no machine took is a stray. */
const IMPORT_LABEL = "bugfork-import";
/** On the disk that keeps an image imported; see {@link Vm.keepImage}. */
export const KEPT_LABEL = "bugfork-kept";
/** Longer than any import, create or fork may take. */
const STRAY_MS = 30 * 60_000;

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface BootOptions {
  name: string;
  image: AppImage;
  cpus: number;
  memoryMiB: number;
  /** What it may be grown to while it runs. */
  mostMemoryMiB?: number;
  env: Record<string, string>;
  labels: Record<string, string>;
}

export type AppImage = OciImage;
export type Shell = Process;

export interface Vm {
  image(reference: string, credential?: string): Promise<AppImage>;
  /** The architecture a machine from this image has ("x86-64" or "arm64"), when the cluster knows it. */
  architecture(image: AppImage): Promise<string | undefined>;
  /** Keeps one unused disk of this image, in place of the one kept for the same key: without any, the cluster may import it from the start again. */
  keepImage(key: string, reference: string, credential?: string): Promise<void>;
  /** Removes the disk of an image no machine was made from. */
  discardImage(image: AppImage): Promise<void>;
  /** Makes a machine with egress off, alone on a new network. Answers once the cluster took it; see {@link Vm.waitRunning}. */
  create(options: BootOptions): Promise<string>;
  waitRunning(machineId: string): Promise<void>;
  /** Gives a running machine more memory, at most what it was made to grow to. */
  grow(machineId: string, memoryMiB: number): Promise<void>;
  exec(machineId: string, argv: string[], options?: { timeoutSec?: number; input?: string; cwd?: string; env?: Record<string, string> }): Promise<ExecResult>;
  readFile(machineId: string, path: string): Promise<string>;
  writeFile(machineId: string, path: string, content: string): Promise<void>;
  capture(machineId: string, name: string): Promise<string>;
  /** A running machine that carries on from the point, with its own copies of the disks and network, and egress off. */
  fork(pointId: string, name: string, labels?: Record<string, string>): Promise<string>;
  stop(machineId: string): Promise<void>;
  /** Stops the machine and removes it with its disks and network. What is gone already is fine. */
  remove(machineId: string): Promise<void>;
  removePoint(pointId: string): Promise<void>;
  /** Removes networks that a dead process made and never gave to a machine. */
  removeStrayNetworks(now?: number): Promise<void>;
  /** Removes imported disks that no machine took, left by a process that died or an import that was given up. */
  removeStrayImages(now?: number): Promise<void>;
  shell(machineId: string, size: { columns: number; rows: number }): Promise<Shell>;
  close(): Promise<void>;
}

/** How long a wait on the cluster may take before it is given up. */
const WAIT_MS = 180_000;
const waiting = () => ({ wait: true as const, signal: AbortSignal.timeout(WAIT_MS) });

export function failureClass(error: unknown): string | undefined {
  return (error as { failure?: { class?: string } } | null)?.failure?.class;
}

async function unlessMissing(run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
  } catch (error) {
    if (failureClass(error) !== "missing") throw error;
  }
}

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/** Connects with VIRTAX_API and VIRTAX_API_KEY unless an endpoint is given. */
export async function virtaxVm(options: { endpoint?: string; apiKey?: string } = {}): Promise<Vm> {
  return new VirtaxVm(await connect(options));
}

class VirtaxVm implements Vm {
  constructor(private readonly client: Client) {}

  // Virtax's docs: "Machines on the same network always reach each other." A fork must not reach another capsule's rows,
  // so every machine gets a network for itself. `make` adds to `undo` what it makes; after a failure that is all
  // removed, newest first, and the network last.
  private async alone(name: string, make: (network: NetworkId, undo: (() => Promise<unknown>)[]) => Promise<string>): Promise<string> {
    const network = (await this.client.network.create({ name: `bugfork-${name}`.slice(0, 128), labels: { [MACHINE_LABEL]: NO_MACHINE } })).id;
    const undo: (() => Promise<unknown>)[] = [() => this.client.network.remove(network)];
    try {
      return await make(network, undo);
    } catch (error) {
      for (const step of undo.reverse()) await unlessMissing(step).catch((left) => console.error(`cleanup of ${name}: ${left}`));
      throw error;
    }
  }

  private async label(network: NetworkId, machineId: string): Promise<void> {
    await this.client.network.update(network, { labels: { [MACHINE_LABEL]: machineId } });
  }

  image(reference: string, credential?: string): Promise<AppImage> {
    return this.client.image.oci(reference, {
      signal: AbortSignal.timeout(WAIT_MS),
      labels: { [IMPORT_LABEL]: "true" },
      ...(credential ? { credentials: credential as never } : {}),
    });
  }

  async keepImage(key: string, reference: string, credential?: string): Promise<void> {
    const labels = { [KEPT_LABEL]: createHash("sha256").update(key).digest("hex").slice(0, 32) };
    const { disk } = await this.client.image.oci(reference, {
      signal: AbortSignal.timeout(WAIT_MS),
      labels,
      ...(credential ? { credentials: credential as never } : {}),
    });
    const { made } = await this.client.disk.get(disk);
    // Not newer ones: another process may be keeping a newer one at this moment.
    for (const old of await this.client.disk.list({ labels })) {
      if (old.id !== disk && old.made <= made) await unlessMissing(() => this.client.disk.remove(old.id));
    }
  }

  async architecture(image: AppImage): Promise<string | undefined> {
    return (await this.client.disk.get(image.disk)).architecture;
  }

  async discardImage(image: AppImage): Promise<void> {
    await unlessMissing(() => this.client.disk.remove(image.disk));
  }

  create(o: BootOptions): Promise<string> {
    return this.alone(o.name, async (network, undo) => {
      const machine = await this.client.machine.create({
        name: o.name,
        labels: o.labels,
        cpus: o.cpus,
        memory: MiB(o.memoryMiB),
        ...(o.mostMemoryMiB ? { most: { cpus: o.cpus, memory: MiB(o.mostMemoryMiB) } } : {}),
        from: o.image,
        env: o.env,
        devices: [this.client.machine.device.net({ name: "main", network, egress: false })],
      });
      undo.push(() => this.removeMachine(machine.id));
      await this.label(network, machine.id);
      return machine.id;
    });
  }

  async waitRunning(id: string): Promise<void> {
    await this.client.machine.until(id as never, "running", { signal: AbortSignal.timeout(WAIT_MS) });
  }

  async grow(id: string, memoryMiB: number): Promise<void> {
    await this.client.machine.resize(id as never, { memory: MiB(memoryMiB) });
  }

  async exec(id: string, argv: string[], o: { timeoutSec?: number; input?: string; cwd?: string; env?: Record<string, string> } = {}): Promise<ExecResult> {
    const timeout = o.timeoutSec ?? 60;
    const ran = await this.client.machine.exec(id as never, argv, {
      timeout,
      signal: AbortSignal.timeout((timeout + 15) * 1000),
      ...(o.input !== undefined ? { input: o.input } : {}),
      ...(o.cwd !== undefined ? { cwd: o.cwd } : {}),
      ...(o.env !== undefined ? { env: o.env } : {}),
    });
    return { code: ran.code, stdout: text(ran.output), stderr: text(ran.errors) };
  }

  readFile(id: string, path: string): Promise<string> {
    return this.client.machine.fs.readText(id as never, path);
  }

  async writeFile(id: string, path: string, content: string): Promise<void> {
    await this.client.machine.fs.write(id as never, path, content);
  }

  async capture(id: string, name: string): Promise<string> {
    const point = await this.client.machine.capture(id as never, { name }, waiting());
    return point.id;
  }

  // As examples/fork.ts forkAll, but from a point that was taken earlier (so its shape, as in rollback.ts).
  fork(pointId: string, name: string, labels?: Record<string, string>): Promise<string> {
    const { client } = this;
    const { device } = client.machine;
    return this.alone(name, async (network, undo) => {
      const point = (await client.point.get(pointId as never)) as OciPoint;
      const copy = async (of: DiskId | undefined, as: string) => {
        if (of === undefined) throw new Error(`point ${pointId} has no disk for ${as}`);
        const disk = await client.disk.copy(of, { name: `${name} ${as}` }, waiting());
        undo.push(() => client.disk.remove(disk.id));
        return disk;
      };
      const boot = await copy(point.disks["boot"], "boot");
      const devices: Device[] = [];
      for (const existing of point.shape.devices) {
        if (existing.name === "boot") continue;
        if (existing.kind === "block") {
          devices.push(device.block({ ...existing, disk: (await copy(point.disks[existing.name], existing.name)).id }));
        } else {
          // A net's egress is not taken over from the point: it must be given on every fork.
          devices.push(device.net({ name: existing.name, network, egress: false }));
        }
      }
      const machine = await client.machine.create({ name, ...(labels ? { labels } : {}), from: await client.image.point(point, { disk: boot }), devices });
      undo.push(() => this.removeMachine(machine.id));
      // Side by side: the label adds no time to a reset.
      await Promise.all([this.waitRunning(machine.id), this.label(network, machine.id)]);
      return machine.id;
    });
  }

  async stop(id: string): Promise<void> {
    await unlessMissing(() => this.client.machine.stop(id as never, { force: true, ...waiting() }));
  }

  async remove(id: string): Promise<void> {
    await this.removeMachine(id);
    // By label only: a network Bugfork did not make for this machine is never touched.
    for (const network of await this.client.network.list({ labels: { [MACHINE_LABEL]: id } })) {
      await unlessMissing(() => this.client.network.remove(network.id));
    }
  }

  private async removeMachine(id: string): Promise<void> {
    try {
      await this.stop(id);
    } catch (error) {
      // Stopped already, or in a phase that cannot be stopped: removing says whether that matters.
      if (failureClass(error) !== "conflict") throw error;
    }
    await unlessMissing(() => this.client.machine.remove(id as never, { disks: "all" }));
  }

  async removePoint(id: string): Promise<void> {
    await unlessMissing(() => this.client.point.remove(id as never));
  }

  async removeStrayImages(now = Date.now()): Promise<void> {
    for (const disk of await this.client.disk.list({ labels: { [IMPORT_LABEL]: "true" }, unused: true, frozen: false })) {
      if (now - disk.made.getTime() < STRAY_MS) continue;
      try {
        await unlessMissing(() => this.client.disk.remove(disk.id));
      } catch (error) {
        // In use after all.
        if (failureClass(error) !== "conflict") throw error;
      }
    }
  }

  async removeStrayNetworks(now = Date.now()): Promise<void> {
    for (const network of await this.client.network.list({ labels: { [MACHINE_LABEL]: NO_MACHINE } })) {
      if (now - network.made.getTime() < STRAY_MS) continue;
      try {
        await unlessMissing(() => this.client.network.remove(network.id));
      } catch (error) {
        // In use after all: the cluster keeps a network that still has a machine.
        if (failureClass(error) !== "conflict") throw error;
      }
    }
  }

  shell(id: string, size: { columns: number; rows: number }): Promise<Shell> {
    return this.client.machine.connect(id as never, { terminal: size });
  }

  close(): Promise<void> {
    return this.client.close();
  }
}
