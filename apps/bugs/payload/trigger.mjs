// node trigger.mjs <baseUrl>: three cards, drag the last one to the top, then drag another one down.
const base = process.argv[2];

async function api(method, path, body) {
  const res = await fetch(base + path, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
}

const ids = [];
for (const title of ["Write the brief", "Book the room", "Send invites"]) {
  const made = await api("POST", "/api/tasks", { title });
  if (made.status !== 201) throw new Error(`create: ${made.status} ${JSON.stringify(made.body)}`);
  ids.push(made.body.doc.id);
}
const [a, b, c] = ids;
const first = await api("POST", `/api/tasks/${c}/move`, { before: a });
console.log(`move ${c} before ${a}: ${first.status}`);
if (first.status !== 200) process.exit(1);
const second = await api("POST", `/api/tasks/${a}/move`, { after: b });
console.log(`move ${a} after ${b}: ${second.status}`);
process.exit(second.status === 500 ? 0 : 1);
