// The task board's API:
//   GET  /api/tasks?sort=_order    the board
//   POST /api/tasks                {"title": "..."}
//   POST /api/tasks/:id/move       {"before": otherId} or {"after": otherId}
import http from "node:http";
import { getPayload, handleEndpoints } from "payload";
import config from "./config.mjs";

const payload = await getPayload({ config });

function call(method, path, headers, body) {
  return handleEndpoints({ config, request: new Request("http://localhost" + path, { method, headers, body }) });
}

/** Moving a card is Payload's own reorder endpoint, next to the card it was dropped on. */
async function move(id, { before, after }, headers) {
  const target = await payload.findByID({ collection: "tasks", id: before ?? after, depth: 0, disableErrors: true });
  if (!target) return Response.json({ error: "no such task" }, { status: 404 });
  return call("POST", "/api/reorder", headers, JSON.stringify({
    collectionSlug: "tasks", orderableFieldName: "_order", docsToMove: [id],
    newKeyWillBe: before === undefined ? "greater" : "less",
    target: { id: target.id, key: target._order },
  }));
}

async function answerTo(req, url, raw, body) {
  const moved = /^\/api\/tasks\/(\d+)\/move$/.exec(url.pathname);
  if (req.method === "POST" && moved) return move(Number(moved[1]), body ?? {}, req.headers);
  if (url.pathname === "/api/tasks" || url.pathname.startsWith("/api/tasks/")) return call(req.method, req.url, req.headers, raw);
  return Response.json({ error: "not found" }, { status: 404 });
}

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost"), chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = chunks.length ? Buffer.concat(chunks) : undefined;
    let body = null;
    try { body = JSON.parse(raw); } catch { /* No JSON body. */ }
    const answer = await answerTo(req, url, raw, body);
    res.writeHead(answer.status, Object.fromEntries(answer.headers));
    res.end(await answer.text());
  } catch (error) {
    console.error(error);
    res.writeHead(500).end();
  }
}).listen(Number(process.env.PORT ?? 3000), () => console.log("ready"));
