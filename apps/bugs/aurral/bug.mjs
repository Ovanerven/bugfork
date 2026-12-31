import { randomBytes, scryptSync } from "node:crypto";
import { createRequire } from "node:module";

const Database = createRequire("/app/backend/server.ts")("better-sqlite3");
// The bundle holds no credentials, so replay signs in as the seeded user with a throwaway password.
const PASSWORD = "capsule-demo";
const api = "http://127.0.0.1:3001/api";
const post = (path, body) =>
  fetch(api + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
let login;
let token;

export default {
  app: { command: ["node", "--max-semi-space-size=4", "--optimize-for-size", "backend/server.ts"], port: 3001, ready: "/api/health" },

  async seed(state) {
    const users = state?.tables?.users ?? [];
    const valid = (u) => Number.isSafeInteger(u.id) && u.id > 0 && /^[\w.-]{1,64}$/.test(u.login) && /^(admin|user)$/.test(u.role);
    if (!Array.isArray(users) || !users.every(valid)) throw new Error("users rows need id, login and role");
    // Through the API, because the running server caches its settings. 401 or 403 means it is already done.
    const done = await post("/onboarding/complete", { authUser: "setup", authPassword: "Throwaway-1!pass" });
    if (!done.ok && done.status !== 401 && done.status !== 403) throw new Error("onboarding answered " + done.status);
    const salt = randomBytes(16);
    const hash = `scrypt$${salt.toString("hex")}$${scryptSync(PASSWORD, salt, 64).toString("hex")}`;
    const db = new Database(process.env.AURRAL_DATA_DIR + "/aurral.db");
    try {
      const insert = db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (?, ?, ?, ?)");
      db.transaction(() => {
        db.prepare("DELETE FROM users").run();
        for (const u of users) insert.run(u.id, u.login, hash, u.role);
      })();
    } finally {
      db.close();
    }
    login = users[0]?.login;
    token = undefined;
  },

  async headers(req) {
    if (req.headers.authorization || !req.url.startsWith("/api/") || !login) return {};
    if (!token) {
      const res = await post("/auth/login", { username: login, password: PASSWORD });
      if (res.ok) token = (await res.json()).token;
    }
    return token ? { authorization: "Bearer " + token } : {};
  },
};
