// Collects two pages from a server that closes the connection when it is asked to, a moment after its answer.
import net from "node:net";
import fetch from "node-fetch";
import { serve } from "/opt/capsule/service.mjs";

const pages = net.createServer((socket) => {
  socket.on("error", () => {});
  socket.on("data", (request) => {
    socket.write("HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\nok");
    if (/^connection: close/im.test(request)) setImmediate(() => socket.end());
  });
});
await new Promise((ready) => pages.listen(0, "127.0.0.1", ready));
const url = `http://127.0.0.1:${pages.address().port}/`;

serve({ name: "collector" }, {
  "GET /collect": async () => {
    const texts = [];
    for (const page of [1, 2, 3, 4]) texts.push(await (await fetch(url + page)).text());
    return { pages: texts.length };
  },
});
