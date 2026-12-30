# Repro Capsule console

For the shared Umami demo, run `npm install && npm run demo` from the repo root with Node 22.12+.
The console and MCP client both use the same simulated service.

For the standalone Ledgerly example, use the following commands.

```sh
npm install
npm run build -w @capsule/mcp -w @capsule/console
npm test -w @capsule/console
npm start -w @capsule/console -- --fake
```

Open [the console](http://127.0.0.1:4310). Set `PORT` to change the loopback port. The demo has one synthetic Ledgerly capsule and one seeded agent fork. Demo timings are simulated.

For live data, set `CAPSULE_API` to the service base URL (default service location `http://127.0.0.1:8787`), supply `CAPSULE_TOKEN` in the environment, and run `npm start -w @capsule/console`. The Node server holds the bearer token. It serves read-only snapshots to the browser. Run it on a trusted local machine.

The browser polls every two seconds. Select a capsule for its timeline, three-column redaction report, bundle JSON or forks and audit events. The default view follows the newest capsule. Selecting a capsule or tab pins its id in the URL. Times are UTC. The timeline displays the service's step durations in milliseconds, including zero.
