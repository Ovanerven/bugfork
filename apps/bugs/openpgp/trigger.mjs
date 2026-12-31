// Sends the service one encrypted order event, as the shop does. Usage: node trigger.mjs <baseUrl>
const base = process.argv[2];
const sample = await (await fetch(`${base}/webhooks/orders/sample`)).json();
const answer = await fetch(`${base}/webhooks/orders`, {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(sample),
});
console.log("POST /webhooks/orders", answer.status, await answer.text());
process.exitCode = answer.status === 500 ? 0 : 1;
