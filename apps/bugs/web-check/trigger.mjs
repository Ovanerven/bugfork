// A page view that came through a proxy, with the header Traefik adds.
const answer = await fetch(process.argv[2] + "/check", { headers: { "x-forwarded-port": "443", "x-forwarded-proto": "https" } });
console.log("GET /check", answer.status, (await answer.text()).slice(0, 200));
process.exitCode = answer.status === 500 ? 0 : 1;
