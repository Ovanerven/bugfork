const body = { sku: "mug", quantity: 2 };
const answer = await fetch(process.argv[2] + "/orders", { method: "POST", body: JSON.stringify(body), headers: {"content-type": "application/json"} });
console.log("POST /orders", answer.status, (await answer.text()).slice(0, 200));
process.exitCode = answer.status === 500 ? 0 : 1;
