// Build time only: a throwaway key pair for this service and one sample event encrypted to it.
const fs = require("node:fs");
const openpgp = require("/app/node_modules/openpgp");

(async () => {
  const { privateKey, publicKey } = await openpgp.generateKey({ type: "rsa", rsaBits: 2048, userIDs: [{ name: "orders" }] });
  const encryptionKeys = await openpgp.readKey({ armoredKey: publicKey });
  const text = JSON.stringify({ order: "ord_1042", total: 129, currency: "EUR", status: "paid" });
  let sample;
  // The SDK redacts anything shaped like a bank account number, which random ciphertext sometimes is.
  do sample = await openpgp.encrypt({ message: await openpgp.createMessage({ text }), encryptionKeys });
  while (/\b[A-Z]{2}\d{2}(?: ?[A-Z\d]){11,30}\b/i.test(sample) || /(?:sk|pk)_|AKIA|ASIA|Bearer/i.test(sample));
  fs.mkdirSync("/etc/orders", { recursive: true });
  fs.writeFileSync("/etc/orders/private.asc", privateKey, { mode: 0o600 });
  fs.writeFileSync("/etc/orders/sample.asc", sample);
})();
