// The next deployment. The first one ran when the image was built.
const answer = await fetch(process.argv[2] + "/deploy", { method: "POST" });
console.log("POST /deploy", answer.status, (await answer.text()).slice(0, 200));
process.exitCode = answer.status === 500 ? 0 : 1;
