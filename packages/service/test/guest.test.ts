// The fake cluster answers for the app without running the program the service sends into a machine,
// so that program is run here, by this computer's node, against a real HTTP server.
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { guestRequest, replayRequest, seed, waitHealthy } from "../src/guest.ts";
import type { Vm } from "../src/vm.ts";
import { fixture } from "./harness.ts";

const local = {
  exec: (_id: string, argv: string[], options: { input?: string } = {}) =>
    new Promise((resolve) => {
      const child = execFile(process.execPath, argv.slice(1), (error, stdout, stderr) => resolve({ code: error ? 1 : 0, stdout, stderr }));
      child.stdin!.end(options.input);
    }),
} as unknown as Vm;

const got: { method: string; url: string; headers: any; body: string }[] = [];
let health = 0;
const server = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  got.push({ method: request.method!, url: request.url!, headers: request.headers, body });
  if (request.url === "/__capsule/health") {
    // Not ready the first two times.
    return void response.writeHead(++health < 3 ? 503 : 200).end(JSON.stringify({ ok: health >= 3, commit: "a1b2c3d" }));
  }
  if (request.url!.startsWith("/api/invoice")) return void response.writeHead(500, { "x-capsule-fingerprint": "abc" }).end('{"error":"x"}');
  response.writeHead(204).end();
});
let port: number;
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => void server.close());

describe("the program run inside a machine", () => {
  it("waits for health, seeds, and replays with query, headers and body", async () => {
    expect(await waitHealthy(local, "m", port, 10)).toEqual({ ok: true, commit: "a1b2c3d" });
    expect(health).toBe(3);
    await seed(local, "m", port, "tok", fixture().state);
    expect(got.at(-1)).toMatchObject({ method: "POST", url: "/__capsule/seed", headers: { "x-capsule-token": "tok" } });
    const answer = await replayRequest(local, "m", port, "trigger", { ...fixture().trigger, query: { period: "a b" } });
    expect(answer).toMatchObject({ status: 500, headers: { "x-capsule-fingerprint": "abc" }, body: '{"error":"x"}' });
    expect(got.at(-1)).toMatchObject({ url: "/api/invoice/preview?period=a+b", headers: { "x-tenant-id": "ten_kobe" } });
    await replayRequest(local, "m", port, "trail", fixture().trail[1]!);
    expect(got.at(-1)).toMatchObject({ method: "POST", body: '{"plan":"starter"}', headers: { "content-type": "application/json" } });
  }, 20_000);

  it("fails with the reason when nothing listens", async () => {
    await expect(replayRequest(local, "m", 1, "trigger", fixture().trigger)).rejects.toThrow(/inside the machine failed/);
  });
});

it("sends every value of a repeated name, in order", () => {
  const query = { "where[roles][contains]": ["cook", "host"], page: "1" };
  const url = new URL(guestRequest(80, "trigger", { ...fixture().trigger, query }).url);
  expect([...url.searchParams]).toEqual([["where[roles][contains]", "cook"], ["where[roles][contains]", "host"], ["page", "1"]]);
});
