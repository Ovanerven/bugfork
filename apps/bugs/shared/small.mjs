// bug.mjs of every small service: no database, and the settings of this environment from bug.json.
import { readFileSync } from "node:fs";

export default {
  app: { command: ["node", "server.js"], port: 3000, ready: "/health", env: JSON.parse(readFileSync("/opt/capsule/env.json", "utf8")) },
  async seed(state) {
    if (Object.keys(state?.tables ?? {}).length) throw new Error("this app has no tables");
  },
};
