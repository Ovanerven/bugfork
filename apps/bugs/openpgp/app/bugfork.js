// The Bugfork hook of this service.
import { createHook, express, replayed } from "/opt/capsule/hook.mjs";

const instance = createHook(
  { name: "order-webhooks", runtime: "node20" },
  // The message is ciphertext, and these errors come from the server and the library.
  { keep: ["body.message", "headers.content-type", "error.message"] },
);
instance.environment(() => ({ services: [], app: { image: process.env.APP_IMAGE, node: process.version } }));

export const bugfork = express(instance);
export const reportError = (error, req) => replayed(error, req.headers["x-capsule-request-id"]);
