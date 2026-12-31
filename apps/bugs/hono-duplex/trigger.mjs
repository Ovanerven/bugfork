const body = { device: "laptop" };
const answer = await fetch(process.argv[2] + "/account/sign-out", { method: "POST", body: JSON.stringify(body), headers: {"content-type": "application/json"} });
console.log("POST /account/sign-out", answer.status, (await answer.text()).slice(0, 200));
process.exitCode = answer.status === 500 ? 0 : 1;
