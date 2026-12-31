import type { RedactionReport, RequestRecord } from "@bugfork/contract";

export interface Entry {
  request: RequestRecord;
  report: RedactionReport;
}

export class Trails {
  private readonly sessions = new Map<string, Entry[]>();
  private readonly limit: number;
  private readonly capacity: number;

  constructor(maxTrail = 20, maxSessions = 256) {
    this.limit = Number.isFinite(maxTrail) ? Math.min(20, Math.max(0, Math.floor(maxTrail))) : 20;
    this.capacity = Number.isFinite(maxSessions) ? Math.max(0, Math.floor(maxSessions)) : 256;
  }

  read(key: string) {
    const entries = this.sessions.get(key);
    if (!entries) return [];
    this.sessions.delete(key);
    this.sessions.set(key, entries);
    return entries.slice();
  }

  /** Removes entry and returns what came before it. Undefined when it is no longer held. */
  cut(key: string, entry: Entry) {
    const entries = this.sessions.get(key);
    const at = entries?.indexOf(entry) ?? -1;
    if (at < 0) return undefined;
    const earlier = entries!.slice(0, at);
    entries!.splice(at, 1);
    return earlier;
  }

  add(key: string, entry: Entry) {
    if (!this.limit || !this.capacity) return;
    if (Buffer.byteLength(JSON.stringify(entry)) > 16_384) throw new Error("Trail entry exceeds 16 KiB");
    const entries = this.read(key);
    if (entries.length === this.limit) entries.shift();
    entries.push(entry);
    this.sessions.set(key, entries);
    if (this.sessions.size > this.capacity) this.sessions.delete(this.sessions.keys().next().value!);
  }
}
