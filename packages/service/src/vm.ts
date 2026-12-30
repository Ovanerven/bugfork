// Every Virtax call the service makes is in this file. Timings and behaviour are tuned here.
import { connect, GiB, type Client, type Device, type DiskId, type NetworkId, type OciImage, type OciPoint, type Process } from "virtax";

export const NETWORK_NAME = "capsule";

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface BootOptions {
  name: string;
  image: AppImage;
  cpus: number;
  memoryGiB: number;
  env: Record<string, string>;
  labels: Record<string, string>;
}

export type AppImage = OciImage;
export type Shell = Process;

export interface Vm {
  image(reference: string, credential?: string): Promise<AppImage>;
  /** Removes the disk of an image no machine was made from. */
  discardImage(image: AppImage): Promise<void>;
  /** Makes a machine with egress off. Answers once the cluster took it; see {@link Vm.waitRunning}. */
  create(options: BootOptions): Promise<string>;
  waitRunning(machineId: string): Promise<void>;
  exec(machineId: string, argv: string[], options?: { timeoutSec?: number; input?: string; cwd?: string }): Promise<ExecResult>;
  readFile(machineId: string, path: string): Promise<string>;
  writeFile(machineId: string, path: string, content: string): Promise<void>;
  capture(machineId: string, name: string): Promise<string>;
  /** A running machine that carries on from the point, with its own copies of the disks and egress off. */
  fork(pointId: string, name: string): Promise<string>;
  stop(machineId: string): Promise<void>;
  /** Stops the machine and removes it with its disks. A machine that is gone already is fine. */
  remove(machineId: string): Promise<void>;
  removePoint(pointId: string): Promise<void>;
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
  #network: Promise<NetworkId> | undefined;

  constructor(private readonly client: Client) {}

  private network(): Promise<NetworkId> {
    this.#network ??= (async () => {
      const found = (await this.client.network.list()).find((n) => n.name === NETWORK_NAME);
      return (found ?? (await this.client.network.create({ name: NETWORK_NAME }))).id;
    })().catch((error) => {
      this.#network = undefined;
      throw error;
    });
    return this.#network;
  }

  image(reference: string, credential?: string): Promise<AppImage> {
    return this.client.image.oci(reference, {
      signal: AbortSignal.timeout(WAIT_MS),
      ...(credential ? { credentials: credential as never } : {}),
    });
  }

  async discardImage(image: AppImage): Promise<void> {
    await unlessMissing(() => this.client.disk.remove(image.disk));
  }

  async create(o: BootOptions): Promise<string> {
    const network = await this.network();
    const machine = await this.client.machine.create({
      name: o.name,
      labels: o.labels,
      cpus: o.cpus,
      memory: GiB(o.memoryGiB),
      from: o.image,
      env: o.env,
      devices: [this.client.machine.device.net({ name: "main", network, egress: false })],
    });
    return machine.id;
  }

  async waitRunning(id: string): Promise<void> {
    await this.client.machine.until(id as never, "running", { signal: AbortSignal.timeout(WAIT_MS) });
  }

  async exec(id: string, argv: string[], o: { timeoutSec?: number; input?: string; cwd?: string } = {}): Promise<ExecResult> {
    const timeout = o.timeoutSec ?? 60;
    const ran = await this.client.machine.exec(id as never, argv, {
      timeout,
      signal: AbortSignal.timeout((timeout + 15) * 1000),
      ...(o.input !== undefined ? { input: o.input } : {}),
      ...(o.cwd !== undefined ? { cwd: o.cwd } : {}),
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
  async fork(pointId: string, name: string): Promise<string> {
    const { client } = this;
    const { device } = client.machine;
    const network = await this.network();
    const point = (await client.point.get(pointId as never)) as OciPoint;
    const copies: DiskId[] = [];
    const copy = async (of: DiskId | undefined, as: string) => {
      if (of === undefined) throw new Error(`point ${pointId} has no disk for ${as}`);
      const disk = await client.disk.copy(of, { name: `${name} ${as}` }, waiting());
      copies.push(disk.id);
      return disk;
    };
    let machineId: string | undefined;
    try {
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
      const machine = await client.machine.create({ name, from: await client.image.point(point, { disk: boot }), devices });
      machineId = machine.id;
      await this.waitRunning(machineId);
      return machineId;
    } catch (error) {
      if (machineId) await this.remove(machineId).catch(() => {});
      else for (const disk of copies) await client.disk.remove(disk).catch(() => {});
      throw error;
    }
  }

  async stop(id: string): Promise<void> {
    await unlessMissing(() => this.client.machine.stop(id as never, { force: true, ...waiting() }));
  }

  async remove(id: string): Promise<void> {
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

  shell(id: string, size: { columns: number; rows: number }): Promise<Shell> {
    return this.client.machine.connect(id as never, { terminal: size });
  }

  close(): Promise<void> {
    return this.client.close();
  }
}
