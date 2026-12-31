// Asks RSSHub for a feed, as a feed reader would.
const base = process.argv[2];
const res = await fetch(`${base}/hotukdeals/hottest`, { signal: AbortSignal.timeout(30_000) });
const body = await res.text();
console.log(`GET /hotukdeals/hottest ${res.status} ${res.ok ? body.match(/<item>/g)?.length + " items" : body.match(/[A-Za-z]*Error: [^<\n]*/)?.[0] ?? ""}`);
process.exitCode = res.status === 503 ? 0 : 1;
