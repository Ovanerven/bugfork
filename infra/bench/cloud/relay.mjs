// Runs in the machine of the side with Bugfork, as root. boxd's ssh server opens no port inside a machine, so requests to
// 127.0.0.1:7999 go as lines of JSON over the output of this process to cloud.mjs, which asks the gateway of this one capsule.
import http from "node:http";
import { createInterface } from "node:readline";
const waiting = new Map();
let last = 0;
http.createServer(async (req, res) => {
  const body = [];
  for await (const part of req) body.push(part);
  const id = ++last;
  waiting.set(id, res);
  process.stdout.write(JSON.stringify({ id, method: req.method, path: req.url, headers: req.headers, body: Buffer.concat(body).toString("base64") }) + "\n");
}).listen(7999, "127.0.0.1");
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, status, headers, body } = JSON.parse(line), res = waiting.get(id);
  waiting.delete(id);
  if (!status) return res?.destroy();
  res?.writeHead(status, headers).end(Buffer.from(body, "base64"));
}).on("close", () => process.exit());
