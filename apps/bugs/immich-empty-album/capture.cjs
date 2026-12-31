// Called where Immich handles errors. Its interceptor sees the real error first, and then replaces it with a general one.
const { createHook, express, replayed } = require("/opt/capsule/hook.mjs");
const { Pool } = require("/usr/src/app/node_modules/pg");

const pool = new Pool({ host: "127.0.0.1", user: "postgres", database: "immich", max: 2 });
pool.on("error", () => {});
const rows = async (text, user) => (await pool.query(text, [user])).rows;
const bugfork = createHook({ name: "immich", runtime: "node22" },
  { keep: ["error.message", "users.admin", "albums.sort", "assets.type", "assets.status"] });
// No file names, no album names, no email address. Only what belongs to the user who saw the error.
bugfork.state("immich", async ({ sessionKey }) => ({
  users: await rows('select id, "isAdmin" as admin from users where id = $1', sessionKey),
  albums: await rows('select id, "ownerId", "order" as sort from albums where "ownerId" = $1 and "deletedAt" is null', sessionKey),
  assets: await rows('select id, "ownerId", type, status, "fileCreatedAt" as at, "deletedAt" from assets where "ownerId" = $1', sessionKey),
  albumAssets: await rows('select l."albumsId" as "albumId", l."assetsId" as "assetId" from albums_assets_assets l join albums a on a.id = l."albumsId" where a."ownerId" = $1', sessionKey),
}));
bugfork.environment(() => ({ services: [], app: { image: process.env.APP_IMAGE, node: process.version, os: "debian 12" } }));
const { errorMiddleware } = express(bugfork, { sessionKey: (req) => req.user?.user?.id ?? "" });

const seen = new WeakSet();

module.exports = (error, req) => {
  if (seen.has(req) || (typeof error?.getStatus === "function" && error.getStatus() < 500)) return;
  seen.add(req);
  replayed(error, req.headers["x-capsule-request-id"]);
  errorMiddleware(error, req, { locals: {} }, () => {});
};
