const body = { when: "03-04-2025 04:00 பிற்பகல்", locale: "ta" };
const answer = await fetch(process.argv[2] + "/appointments", { method: "POST", body: JSON.stringify(body), headers: {"content-type": "application/json"} });
console.log("POST /appointments", answer.status, (await answer.text()).slice(0, 200));
process.exitCode = answer.status === 500 ? 0 : 1;
