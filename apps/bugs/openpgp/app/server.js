// Receives PGP-encrypted order events from a shop and decrypts them with this service's key.
import { readFile } from "node:fs/promises";
import express from "express";
import openpgp from "openpgp";
import { bugfork, reportError } from "./bugfork.js";

const KEYS = "/etc/orders";
const app = express();
app.use(express.json({ limit: "64kb" }), bugfork.middleware);

app.get("/health", (req, res) => res.json({ ok: true }));

// A sample event, for testing an integration.
app.get("/webhooks/orders/sample", async (req, res, next) => {
  try {
    res.json({ message: await readFile(`${KEYS}/sample.asc`, "utf8") });
  } catch (error) {
    next(error);
  }
});

app.post("/webhooks/orders", async (req, res, next) => {
  try {
    const decryptionKeys = await openpgp.readPrivateKey({ armoredKey: await readFile(`${KEYS}/private.asc`, "utf8") });
    const message = await openpgp.readMessage({ armoredMessage: req.body.message });
    const { data } = await openpgp.decrypt({ message, decryptionKeys });
    res.json({ ok: true, order: JSON.parse(data).order });
  } catch (error) {
    next(error);
  }
});

app.use(bugfork.errorMiddleware, (error, req, res, next) => {
  console.error(error);
  reportError(error, req);
  res.status(500).json({ error: error.message });
});

app.listen(Number(process.env.PORT ?? 3000));
