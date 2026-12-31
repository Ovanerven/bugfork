const body = { sensor: "roof", count: 4, samples: Buffer.from(new Float32Array([20.5, 21, 21.5, 22]).buffer).toString("base64") };
const answer = await fetch(process.argv[2] + "/readings", { method: "POST", body: JSON.stringify(body), headers: {"content-type": "application/json"} });
console.log("POST /readings", answer.status, (await answer.text()).slice(0, 200));
process.exitCode = answer.status === 500 ? 0 : 1;
