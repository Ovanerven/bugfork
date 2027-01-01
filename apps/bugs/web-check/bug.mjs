import { createHook, express, replayed } from "/opt/capsule/hook.mjs";

export default {
  app: { command: ["node", "server.js"], port: 3000, ready: "/robots.txt" },

  seed() {},
};

/** Called by server.js. The bundle keeps the proxy's headers. */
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
