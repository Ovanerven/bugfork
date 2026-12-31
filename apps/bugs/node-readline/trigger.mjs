const body = { lines: Array.from({ length: 1200 }, (_, i) => "row" + i).join("\n") };
const answer = await fetch(process.argv[2] + "/import", { method: "POST", body: JSON.stringify(body), headers: {"content-type": "application/json"} });
console.log("POST /import", answer.status, (await answer.text()).slice(0, 200));
process.exitCode = answer.status === 500 ? 0 : 1;
