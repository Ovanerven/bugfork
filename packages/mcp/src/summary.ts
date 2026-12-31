import type { CapsuleRecord } from "@bugfork/contract";

/** One sentence on what the failure needs, from the control runs. A missing fact is left out. */
export function summary(record: CapsuleRecord): string | undefined {
  const { needs, bundle, timeline } = record;
  if (!needs) return;
  const dev = needs.controls.find(c => c.name === "dev-environment");
  const without = needs.controls.find(c => c.name === "no-history");
  // The service ends the replay step's detail with the status the trigger answered.
  const replayed = /\s([1-5]\d\d)$/.exec(String(timeline.findLast(s => s.step === "replay" && s.ok)?.detail ?? ""))?.[1];
  const http = (status?: number | string) => status ? ` (HTTP ${status})` : "";
  type Control = NonNullable<typeof dev>;
  // Only a 2xx or 3xx answer counts as working, the same rule as verify.
  const works = (c: Control) => !c.reproduced && c.status >= 200 && c.status < 400;
  const production = `production's environment${http(replayed)}`;

  if (needs.verdict === "environment") {
    if (!dev || dev.reproduced) return `Fails in ${production}.`;
    return works(dev)
      ? `Fails in ${production}, works in the developer's${http(dev.status)}: look at the environment, not only the code.`
      : `Fails in ${production}, and the developer's environment gives a different result${http(dev.status)}: look at the environment, not only the code.`;
  }
  if (needs.verdict === "history") {
    const n = bundle.trail.length;
    const earlier = n === 0 ? "the earlier requests" : n === 1 ? "the 1 earlier request" : `the ${n} earlier requests`;
    let text = `Fails ${without && !without.reproduced ? "only " : ""}after ${earlier}${http(replayed)}`;
    if (without && !without.reproduced) {
      text += `; without them ${works(without) ? "it works" : "the result is different"}${http(without.status)}: look at the state they leave behind`;
    }
    if (dev?.reproduced) text += `. The developer's environment gives the same error${http(dev.status)}`;
    return text + ".";
  }
  if (needs.verdict === "not-isolated") {
    return dev?.reproduced && needs.controls.every(c => c.reproduced)
      ? "The cause was not isolated: the same error appeared in every control run."
      : "The cause was not isolated.";
  }
}
