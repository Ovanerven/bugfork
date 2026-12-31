await fetch(process.argv[2] + "/badge.svg"); // The first one works.
const answer = await fetch(process.argv[2] + "/badge.svg", { method: "GET" });
console.log("GET /badge.svg", answer.status, (await answer.text()).slice(0, 200));
process.exitCode = answer.status === 500 ? 0 : 1;
