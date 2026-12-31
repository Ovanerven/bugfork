#!/usr/bin/env node
// capsule-restart: loads the code on disk into the running app. Exits 1 with the app's log if it does not start.
import http from "node:http";
http.request({ socketPath: "/tmp/capsule-restart.sock", method: "POST" }, async (res) => {
  let body = "";
  for await (const chunk of res) body += chunk;
  if (res.statusCode === 200) return;
  console.error("capsule-restart: " + JSON.parse(body).error);
  process.exitCode = 1;
}).on("error", (error) => {
  console.error("capsule-restart: " + error.message);
  process.exitCode = 1;
}).end();
