// A visitor from Chile. Cloudflare adds the country to the request.
const answer = await fetch(process.argv[2] + "/", { headers: { "cf-ipcountry": "CL" } });
console.log("GET / from Chile", answer.status, (await answer.text()).slice(0, 200));
process.exitCode = answer.status === 500 ? 0 : 1;
