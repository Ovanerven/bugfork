import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createRequire } from "node:module";

const { Client } = createRequire("/usr/src/app/package.json")("pg");
const run = (user, ...command) => execFileSync("gosu", [user, ...command], { stdio: "inherit" });
const postgres = (...args) => run("postgres", "pg_ctl", "-D", process.env.PGDATA, ...args);
const query = async (work, database = "immich") => {
  const db = new Client({ host: "127.0.0.1", user: "postgres", database });
  await db.connect();
  try { return await work(db); } finally { await db.end(); }
};
// The bundle holds no credentials, so replay signs in as the seeded user with a session made here.
const token = randomBytes(24).toString("hex");
const digest = (kind, text) => createHash(kind).update(text).digest();

// `node dist/main` starts this worker as a child. Started directly, a restart ends it for certain.
const app = { command: ["node", "dist/workers/api.js"], port: 2283, ready: "/api/server/ping", env: { IMMICH_PORT: "2283" } };
const services = () => {
  postgres("-o", "-c listen_addresses=127.0.0.1 -k /tmp", "-l", "/tmp/pg.log", "-w", "start");
  run("redis", "redis-server", "--bind", "127.0.0.1", "--daemonize", "yes", "--save", "", "--dir", "/tmp");
};

export default {
  app,
  before: services,
  after: () => postgres("-w", "-m", "fast", "stop"),
  headers: () => ({ "x-immich-user-token": token }),
  async seed(state) {
    const { users = [], albums = [], assets = [], albumAssets = [] } = state?.tables ?? {};
    if (!users.length) throw new Error("state.tables.users is empty");
    await query(async (db) => {
      await db.query("begin");
      await db.query("delete from users");
      for (const u of users) {
        await db.query('insert into users (id, email, name, "isAdmin") values ($1, $2, $3, $4)', [u.id, u.id + "@example.com", "Replay", u.admin === true]);
        await db.query('insert into sessions (token, "userId") values ($1, $2)', [digest("sha256", token).toString("base64"), u.id]);
      }
      for (const a of albums) await db.query('insert into albums (id, "ownerId", "order") values ($1, $2, $3)', [a.id, a.ownerId, a.sort]);
      for (const a of assets) {
        await db.query(`insert into assets (id, "deviceAssetId", "ownerId", "deviceId", type, status, "originalPath", "originalFileName", checksum,
          "fileCreatedAt", "fileModifiedAt", "localDateTime", "deletedAt") values ($1, $2, $3, 'replay', $4, $5, $2, 'replay.jpg', $6, $7, $7, $7, $8)`,
        [a.id, "replay-" + a.id, a.ownerId, a.type, a.status, digest("sha1", a.id), a.at, a.deletedAt ?? null]);
      }
      for (const l of albumAssets) await db.query('insert into albums_assets_assets ("albumsId", "assetsId") values ($1, $2)', [l.albumId, l.assetId]);
      await db.query("commit");
    });
  },
};

if (process.argv[2] === "--first-start") {
  services();
  run("postgres", "createdb", "-h", "/tmp", "immich");
  const child = spawn(app.command[0], app.command.slice(1), { cwd: "/usr/src/app", env: { ...process.env, ...app.env }, stdio: "inherit" });
  const until = Date.now() + 120_000;
  while (!(await fetch(`http://127.0.0.1:2283${app.ready}`).then((r) => r.ok, () => false))) {
    if (Date.now() > until || child.exitCode !== null) throw new Error("Immich did not start");
    await new Promise((r) => setTimeout(r, 300));
  }
  child.kill("SIGKILL");
  postgres("-w", "-m", "fast", "stop");
  run("redis", "redis-cli", "shutdown", "nosave");
  process.exit(0);
}
