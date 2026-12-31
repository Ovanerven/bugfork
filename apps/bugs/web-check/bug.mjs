import { createHook, express, replayed } from "/opt/capsule/hook.mjs";

export default {
  app: { command: ["node", "server.js"], port: 3000, ready: "/robots.txt" },
  // Web-Check has no database.
  seed() {},
};

/** Called by server.js. The proxy's headers are the point of this bug, so the bundle keeps them. */
export function capture() {
  const bugfork = createHook({ name: "web-check", runtime: "node22" },
    { keep: ["error.message", "headers.x-forwarded-port", "headers.x-forwarded-proto"] });
  bugfork.environment(() => ({ services: [], app: { image: process.env.APP_IMAGE, node: process.version, os: "debian 12" } }));
  const { middleware, errorMiddleware } = express(bugfork, { sessionKey: () => "web-check" });
  globalThis.bugforkCapture = (error, req, res) => {
    replayed(error, req.headers["x-capsule-request-id"]);
    errorMiddleware(error, req, res, () => {});
  };
  return middleware;
}
