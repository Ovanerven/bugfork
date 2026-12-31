const answer = await fetch(process.argv[2] + "/price?item=mug", { method: "GET" });
console.log("GET /price?item=mug", answer.status, (await answer.text()).slice(0, 200));
process.exitCode = answer.status === 500 ? 0 : 1;
