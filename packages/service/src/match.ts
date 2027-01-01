// Which image to boot and at what size, so that the replay VM matches what the bundle recorded. No I/O.
// A bundle only chooses among the operator's images: nothing it names is ever booted.
import type { BundleV1, CapsuleRecord } from "@bugfork/contract";
import type { Config } from "./config.ts";

export type Match = NonNullable<CapsuleRecord["matched"]>;

/** An operator reference without a tag or digest gets the bundle's commit as its tag. */
export function tagged(reference: string, commit: string): string {
  const has = reference.includes("@") || reference.slice(reference.lastIndexOf("/") + 1).includes(":");
  return has ? reference : `${reference}:${commit}`;
}

/** The developer's memory where it is more than production's, in the steps of 128 MiB in which a machine grows. */
export function grownMemory(memoryMiB: number, devMemoryMiB: number | undefined): number | undefined {
  const more = devMemoryMiB ? Math.floor((devMemoryMiB - memoryMiB) / 128) * 128 : 0;
  return more > 0 ? memoryMiB + more : undefined;
}

/** Anything but a finite positive number counts as not recorded. */
const recorded = (value: unknown): value is number => Number.isFinite(value) && (value as number) > 0;

export function matchEnvironment(bundle: BundleV1, config: Config): Match {
  const notes: string[] = [];
  const image = matchImage(bundle, config, notes);
  const size = matchSize(bundle, config, notes);
  return { ...image, ...size, ...(notes.length ? { notes } : {}) };
}

function matchImage({ app, environment }: BundleV1, config: Config, notes: string[]): Pick<Match, "image" | "services"> {
  const map = config.replayImages;
  const services: string[] = [];
  for (const { name, image } of environment?.services ?? []) {
    if (!image) notes.push(`Service ${name} was recorded without an image.`);
    else if (!map.has(image)) throw new Error(`No replay image for the recorded service image ${image}. Add it to BUGFORK_REPLAY_IMAGES.`);
    else if (!services.includes(image)) services.push(image);
  }
  const own = environment?.app?.image;
  if (own && !map.has(own)) notes.push(`The recorded app image ${own} is not in BUGFORK_REPLAY_IMAGES, so it did not choose the replay image.`);

  const wanted = [...services, ...(own && map.has(own) ? [own] : [])];
  const references = new Set(wanted.map((recordedImage) => map.get(recordedImage)!));
  if (references.size > 1) {
    const pairs = wanted.map((recordedImage) => `${recordedImage} -> ${map.get(recordedImage)}`).join(", ");
    throw new Error(`One replay image holds the app and its services, but BUGFORK_REPLAY_IMAGES gives different ones: ${pairs}`);
  }
  let [reference] = references;
  if (!reference) {
    reference = config.appImage;
    if (!reference) {
      throw new Error(`BUGFORK_APP_IMAGE is not set, and the bundle records no service image and ${own ? `its app image ${own} is not in BUGFORK_REPLAY_IMAGES` : "no app image"}`);
    }
    notes.push("No recorded image chose the replay image: BUGFORK_APP_IMAGE is the operator's choice, not a match.");
  }
  return { image: tagged(reference, app.commit), services };
}

function matchSize({ environment }: BundleV1, config: Config, notes: string[]): Pick<Match, "cpus" | "memoryMiB"> {
  const machine = environment?.machine;

  let cpus = config.cpus;
  if (recorded(machine?.cpus)) {
    // The cluster gives whole processors; a cgroup quota can be a fraction.
    const whole = Math.ceil(machine.cpus);
    cpus = Math.min(whole, config.maxCpus);
    if (whole !== machine.cpus) notes.push(`Production had ${machine.cpus} CPUs, rounded up to ${whole}.`);
    if (cpus !== whole) notes.push(`Production had ${machine.cpus} CPUs, limited to ${cpus} by BUGFORK_MAX_CPUS.`);
  } else notes.push(`Production's CPU count was not recorded: using BUGFORK_CPUS (${cpus}).`);

  let memoryMiB = Math.round(config.memoryGiB * 1024);
  if (recorded(machine?.memoryMiB)) {
    memoryMiB = Math.min(config.maxMemoryMiB, Math.max(config.minMemoryMiB, Math.round(machine.memoryMiB)));
    if (memoryMiB !== machine.memoryMiB) notes.push(`Production had ${machine.memoryMiB} MiB of memory, this VM has ${memoryMiB} MiB.`);
    notes.push("The app and its services share this VM's memory.");
  } else notes.push(`Production's memory was not recorded: using BUGFORK_MEMORY_GIB (${memoryMiB} MiB).`);

  return { cpus, memoryMiB };
}
