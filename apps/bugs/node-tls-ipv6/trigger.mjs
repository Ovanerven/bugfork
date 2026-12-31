const answer = await fetch(process.argv[2] + "/stock", { method: "GET" });
console.log("GET /stock", answer.status, (await answer.text()).slice(0, 200));
process.exitCode = answer.status === 500 ? 0 : 1;
