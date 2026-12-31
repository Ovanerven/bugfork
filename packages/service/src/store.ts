import { appendFileSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AuditEntry, CapsuleRecord } from "@bugfork/contract";

export interface Stored {
  record: CapsuleRecord;
  /** Handles that are not part of the API's record. */
  internal: {
    sourceMachineId?: string;
    /** Point of the machine after the seed and before the trail, until the control run no longer needs it. */
    seededPointId?: string;
    /** The token the app in this capsule's machines asks of a seed. Never part of an API answer. */
    replayToken?: string;
    /** The commit of /app when the point was taken. */
    baseCommit?: string;
    /** By fork: the hash of the diff that passed verify, so that only that diff becomes a pull request. */
    verified?: Record<string, { sha256: string; at: string; status: number; expectStatus?: number }>;
    /** Machines that still have to be removed. */
    doomed: string[];
  };
}

export class Gone extends Error {
  constructor(id: string) {
    super(`capsule ${id} was purged or expired`);
  }
}

export const CAPSULE_ID = /^cap_[A-Za-z0-9_-]{1,80}$/;

/** One JSON file per capsule and an append-only audit file. Writes are atomic; updates are locked across processes. */
export class Store {
  private readonly capsules: string;
  private readonly auditFile: string;

  constructor(dir: string) {
    this.capsules = join(dir, "capsules");
    this.auditFile = join(dir, "audit.jsonl");
    mkdirSync(this.capsules, { recursive: true, mode: 0o700 });
  }

  private path(id: string): string {
    if (!CAPSULE_ID.test(id)) throw new Gone(id);
    return join(this.capsules, `${id}.json`);
  }

  private write(stored: Stored): void {
    const path = this.path(stored.record.id);
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(stored, null, 2), { mode: 0o600 });
    renameSync(temporary, path);
  }

  private locked<T>(id: string, run: () => T): T {
    const lock = `${this.path(id)}.lock`;
    const deadline = Date.now() + 10_000;
    for (;;) {
      try {
        mkdirSync(lock);
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        // A lock is held for microseconds; an old one was left by a process that died.
        try {
          if (Date.now() - statSync(lock).mtimeMs > 5_000) rmSync(lock, { recursive: true, force: true });
        } catch { /* released meanwhile */ }
        if (Date.now() > deadline) throw new Error(`capsule ${id} stays locked`);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
      }
    }
    try {
      return run();
    } finally {
      rmSync(lock, { recursive: true, force: true });
    }
  }

  get(id: string): Stored | undefined {
    try {
      return JSON.parse(readFileSync(this.path(id), "utf8")) as Stored;
    } catch (error) {
      if (error instanceof Gone || (error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  list(): Stored[] {
    return readdirSync(this.capsules)
      .filter((name) => name.endsWith(".json"))
      .map((name) => this.get(name.slice(0, -5)))
      .filter((stored): stored is Stored => stored !== undefined)
      .sort((a, b) => b.record.bundle.createdAt.localeCompare(a.record.bundle.createdAt));
  }

  /** False when a capsule with this id is stored already. */
  create(stored: Stored): boolean {
    return this.locked(stored.record.id, () => {
      if (this.get(stored.record.id)) return false;
      this.write(stored);
      return true;
    });
  }

  /** Fails with {@link Gone} when the capsule was deleted, and when it expired unless `expired` is allowed. */
  update(id: string, change: (stored: Stored) => void, options: { expired?: boolean } = {}): Stored {
    return this.locked(id, () => {
      const stored = this.get(id);
      if (!stored || (stored.record.status === "expired" && !options.expired)) throw new Gone(id);
      change(stored);
      this.write(stored);
      return stored;
    });
  }

  delete(id: string): void {
    this.locked(id, () => rmSync(this.path(id), { force: true }));
  }

  audit(entry: Omit<AuditEntry, "at">): void {
    appendFileSync(this.auditFile, JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n", { mode: 0o600 });
  }

  readAudit(): AuditEntry[] {
    let raw: string;
    try {
      raw = readFileSync(this.auditFile, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    return raw.split("\n").filter(Boolean).map((line) => JSON.parse(line) as AuditEntry);
  }
}
