import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { BugforkService, ServiceError } from "./service.ts";
import { Gone } from "./store.ts";
import { failureClass } from "./vm.ts";

const BODY_LIMIT = 5 * 1024 * 1024;
const digest = (value: string) => createHash("sha256").update(value).digest();

async function json(request: IncomingMessage, optional = false): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > BODY_LIMIT) throw new ServiceError(413, "body too large");
    chunks.push(chunk as Buffer);
  }
  if (optional && !size) return {};
  let value: unknown;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new ServiceError(400, "body is not JSON");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ServiceError(400, "body must be a JSON object");
  return value as Record<string, unknown>;
}

function text(value: unknown, name: string): string {
  if (typeof value !== "string" || !value) throw new ServiceError(400, `${name} must be a non-empty string`);
  return value;
}

type Handler = (parts: string[], request: IncomingMessage, url: URL, actor: string | undefined) => unknown;

export function createApp(service: BugforkService): Server {
  const { config } = service;
  if (!config.apiToken) throw new Error("BUGFORK_TOKEN is not set: the API would be open");
  const token = digest(`Bearer ${config.apiToken}`);
  const seen = (actor: string | undefined, detail: string, capsuleId?: string) =>
    service.store.audit({ actor: actor ?? "api", action: "open", detail, ...(capsuleId ? { capsuleId } : {}) });

  const routes: [string, RegExp, Handler][] = [
    ["GET", /^\/api\/capsules$/, // list and audit reads are not audited: the console polls them every 2 s and they hold no bundle data
    () => service.list()],
    ["GET", /^\/api\/capsules\/([^/]+)$/, ([id], _r, _u, actor) => {
      const record = service.show(id!);
      seen(actor, "show", record.id);
      return record;
    }],
    ["POST", /^\/api\/capsules\/([^/]+)\/forks$/, async ([id], request) => {
      const body = await json(request);
      if (body.purpose !== "agent" && body.purpose !== "human") throw new ServiceError(400, 'purpose must be "agent" or "human"');
      const { machineId } = await service.fork(id!, body.purpose, text(body.by, "by").slice(0, 100));
      return { machineId };
    }],
    ["POST", /^\/api\/forks\/([^/]+)\/exec$/, async ([machine], request, _u, actor) => {
      const { argv, timeoutSec } = await json(request);
      if (!Array.isArray(argv) || !argv.length || !argv.every((a) => typeof a === "string")) throw new ServiceError(400, "argv must be a non-empty array of strings");
      if (timeoutSec !== undefined && timeoutSec !== null && !(typeof timeoutSec === "number" && timeoutSec > 0)) throw new ServiceError(400, "timeoutSec must be a positive number");
      return service.exec(machine!, argv as string[], (timeoutSec as number | null) ?? undefined, actor);
    }],
    ["GET", /^\/api\/forks\/([^/]+)\/files$/, ([machine], _r, url, actor) => service.read(machine!, text(url.searchParams.get("path"), "path"), actor)],
    ["PUT", /^\/api\/forks\/([^/]+)\/files$/, async ([machine], request, _u, actor) => {
      const { path, content } = await json(request);
      if (typeof content !== "string") throw new ServiceError(400, "content must be a string");
      return service.write(machine!, text(path, "path"), content, actor);
    }],
    ["POST", /^\/api\/forks\/([^/]+)\/replay$/, ([machine], _r, _u, actor) => service.replay(machine!, actor)],
    ["POST", /^\/api\/forks\/([^/]+)\/reset$/, ([machine], _r, _u, actor) => service.reset(machine!, actor)],
    ["POST", /^\/api\/forks\/([^/]+)\/verify$/, async ([machine], request, _u, actor) => {
      const { expectStatus, acceptAnswer } = await json(request, true);
      if (acceptAnswer !== undefined && typeof acceptAnswer !== "boolean") throw new ServiceError(400, "acceptAnswer must be true or false");
      return service.verify(machine!, actor, expectStatus as number | undefined, acceptAnswer);
    }],
    ["POST", /^\/api\/forks\/([^/]+)\/apply$/, async ([machine], request, _u, actor) => {
      const { patch } = await json(request);
      if (typeof patch !== "string") throw new ServiceError(400, "patch must be a string");
      return service.apply(machine!, patch, actor);
    }],
    ["GET", /^\/api\/forks\/([^/]+)\/diff$/, ([machine], _r, _u, actor) => service.diff(machine!, actor)],
    ["GET", /^\/api\/forks\/([^/]+)\/verified-diff$/, ([machine], _r, _u, actor) => service.verifiedDiff(machine!, actor)],
    ["DELETE", /^\/api\/forks\/([^/]+)$/, ([machine], _r, _u, actor) => service.remove(machine!, actor)],
    ["GET", /^\/api\/audit$/, () => service.store.readAudit()],
  ];

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const reply = (status: number, body: unknown) => {
      response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      response.end(JSON.stringify(body));
    };
    try {
      const url = new URL(request.url ?? "/", "http://service");
      const origin = request.headers.origin;
      if (origin && config.consoleOrigins.includes(origin)) {
        response.setHeader("access-control-allow-origin", origin);
        response.setHeader("vary", "origin");
        response.setHeader("access-control-allow-methods", "GET, POST, PUT, DELETE, OPTIONS");
        response.setHeader("access-control-allow-headers", "authorization, content-type, x-capsule-actor");
      }
      if (request.method === "OPTIONS") return void response.writeHead(204).end();

      if (request.method === "POST" && url.pathname === "/api/ingest") {
        const header = request.headers["x-capsule-signature"];
        const { record, created } = service.ingest(await json(request), typeof header === "string" ? header : undefined);
        if (created) service.startReproduce(record.id);
        return reply(created ? 202 : 200, { id: record.id, status: record.status });
      }

      if (!timingSafeEqual(digest(request.headers.authorization ?? ""), token)) throw new ServiceError(401, "unauthorized");
      const header = request.headers["x-capsule-actor"];
      const actor = typeof header === "string" && header ? header.slice(0, 100) : undefined;
      for (const [method, pattern, handler] of routes) {
        const match = method === request.method ? pattern.exec(url.pathname) : null;
        if (!match) continue;
        let parts: string[];
        try {
          parts = match.slice(1).map(decodeURIComponent);
        } catch {
          throw new ServiceError(400, "bad path");
        }
        return reply(200, await handler(parts, request, url, actor));
      }
      throw new ServiceError(404, "not found");
    } catch (error) {
      if (error instanceof ServiceError) return reply(error.status, { error: error.message });
      if (error instanceof Gone) return reply(410, { error: error.message });
      const kind = failureClass(error);
      if (kind) return reply(kind === "missing" ? 404 : kind === "conflict" ? 409 : 502, { error: (error as Error).message.slice(0, 300) });
      console.error(error);
      reply(500, { error: "internal error" });
    }
  }

  return createServer((request, response) => void handle(request, response));
}
