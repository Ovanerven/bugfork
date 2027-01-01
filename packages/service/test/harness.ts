import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BundleV1 } from "@bugfork/contract";
import { sign } from "@bugfork/sdk";
import type { AddressInfo } from "node:net";
import { expect } from "vitest";
import { loadConfig } from "../src/config.ts";
import { buggyApp, fakeCluster, type FakeApp } from "../src/fake.ts";
import type { GuestRequest } from "../src/guest.ts";
import { createApp } from "../src/http.ts";
import { BugforkService } from "../src/service.ts";
import { KEPT_LABEL, type Vm } from "../src/vm.ts";

export const SECRET = "dev-secret";
export const TOKEN = "api-token";

export const fixture = (): BundleV1 => JSON.parse(readFileSync(new URL("../fixtures/ledgerly-bundle.json", import.meta.url), "utf8"));
export const umami = (): BundleV1 => JSON.parse(readFileSync(new URL("../fixtures/umami-bundle.json", import.meta.url), "utf8"));
export const signed = (change: (bundle: BundleV1) => void, from = fixture): BundleV1 => {
  const bundle = from();
  change(bundle);
  bundle.signature = sign(bundle, SECRET);
  return bundle;
};

export interface Options {
  app?: FakeApp;
  env?: Record<string, string>;
  wrap?: (vm: Vm) => Vm;
}

export async function harness(options: Options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "capsule-"));
  const seen: { machine: string; request: GuestRequest }[] = [];
  // Fails with the error of the ingested bundle whose trigger this is.
  const bug = buggyApp(({ url }) => service.list().find((r) => r.bundle.trigger.path === new URL(url).pathname)?.bundle.error);
  const app: FakeApp = {
    request(request, machine) {
      seen.push({ machine, request });
      return options.app?.request?.(request, machine) ?? bug.request!(request, machine);
    },
    command: (exec) => options.app?.command?.(exec),
  };
  const cluster = await fakeCluster(app);
  const config = loadConfig({
    BUGFORK_DATA_DIR: dir,
    BUGFORK_INGEST_SECRET: SECRET,
    BUGFORK_TOKEN: TOKEN,
    BUGFORK_DIAGNOSE: "off", // Needs a real debugger: see diagnose.test.ts.
    BUGFORK_APP_IMAGE: "registry.invalid/ledgerly",
    ...options.env,
  });
  const service = new BugforkService(config, async () => {
    const vm = await cluster.connect();
    return options.wrap?.(vm) ?? vm;
  });
  const server = createApp(service);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  async function api(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const response = await fetch(url + path, {
      method,
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : undefined };
  }

  const ingest = (bundle: BundleV1 = fixture(), signature = bundle.signature) =>
    api("POST", "/api/ingest", bundle, { authorization: "", "x-capsule-signature": signature });

  async function captured(bundle: BundleV1 = fixture()) {
    expect((await ingest(bundle)).status).toBe(202);
    await service.drain();
    const record = service.show(bundle.id);
    expect(record.status).toBe("captured");
    return record;
  }

  const state = cluster.control.state;
  const creates = () => cluster.control.server.calls.filter((c) => c.method === "Machine.Create").map((c) => c.request as any);

  return {
    dir, service, config, url, api, ingest, captured, seen, creates,
    control: cluster.control,
    machines: () => [...state.machines.keys()] as string[],
    points: () => [...state.points.keys()] as string[],
    /** Without the one disk that is kept of each configured image. */
    disks: () => [...state.disks.values()].filter((d: any) => !d.labels?.[KEPT_LABEL]).length,
    kept: () => [...state.disks.values()].filter((d: any) => d.labels?.[KEPT_LABEL]).length,
    networks: () => [...state.networks.values()] as { id: string; name: string; labels: Record<string, string> }[],
    async close() {
      server.close();
      server.closeAllConnections();
      await service.close();
      await cluster.control.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export type Harness = Awaited<ReturnType<typeof harness>>;

/** Every net of every machine ever asked for has egress off. */
export function expectNoEgress(h: Harness, atLeast: number) {
  const creates = h.creates();
  expect(creates.length).toBeGreaterThanOrEqual(atLeast);
  for (const create of creates) {
    const nets = create.devices.filter((d: any) => d.net);
    expect(nets.length).toBeGreaterThan(0);
    // How `egress: false` is written on the wire.
    for (const { net } of nets) expect(net.egress).toEqual({ egress: "everything", everything: false });
  }
  expect(h.control.server.calls.some((c) => c.method === "Machine.Egress")).toBe(false);
}
