import { FakeBackend, HttpBackend } from "@bugfork/mcp/backend";
import { consoleServer } from "./server.js";

const demo = process.argv.includes("--fake");
const backend = demo ? new FakeBackend({ seedFork: true }) : new HttpBackend();
const port = Number(process.env.PORT ?? 4310);
consoleServer(backend, demo).listen(port, "127.0.0.1", () => {
  console.log(`Bugfork console at http://127.0.0.1:${port} ${demo ? "(synthetic demo)" : ""}`);
});
