// Asks a stock server for a level. That server has an IPv6 address in its certificate.
import { readFileSync } from "node:fs";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import { serve } from "/opt/capsule/service.mjs";

const cert = readFileSync("/etc/service/stock-cert.pem");
const stock = https.createServer({ cert, key: readFileSync("/etc/service/stock-key.pem") }, (req, res) => res.end('{"level":12}'));
await new Promise((ready) => stock.listen(0, "127.0.0.1", ready));

// The connection goes through a local tunnel, so the host in the URL is the IPv6 address.
const tunnel = new https.Agent();
tunnel.createConnection = () => tls.connect({ host: "::1", ca: cert, socket: net.connect(stock.address().port, "127.0.0.1") });

serve({ name: "shop" }, {
  "GET /stock": () => new Promise((resolve, reject) => {
    https.get({ host: "::1", path: "/", agent: tunnel }, async (res) => {
      let body = "";
      for await (const chunk of res) body += chunk;
      resolve(JSON.parse(body));
    }).on("error", (error) => reject(new Error("stock server: " + error.message, { cause: error })));
  }),
});
