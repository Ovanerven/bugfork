import { readFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { loadConfig, type Config } from "./config.ts";
import { createApp } from "./http.ts";
import { prCommand } from "./pull-request.ts";
import { bigMs, bold, dim, green, NEEDS, red, renderNeeds, renderRecord, renderStep, renderVariations, renderVerification } from "./render.ts";
import { BugforkService, ServiceError } from "./service.ts";
import { virtaxVm, type Vm } from "./vm.ts";

const USAGE = `bugfork <command>

  serve [--fake]                       HTTP service, ingest and TTL sweeper
  reproduce <bundle.json> [--replace] [--fake]
                                       run the pipeline once and show the timings
  list | show <id> [--json]
  open <id> [--rm]                     human fork with a shell at the bug (--rm: remove it on exit)
  fork <id> [--agent] [--by <name>]
  reset <machineId>
  verify <machineId> [--accept-answer]  check a fix (--accept-answer: pass it although a working copy answers differently)
  elsewhere <machineId>                try the change in this fork on other machine sizes, and on every image in BUGFORK_TRY_IMAGES
  pr <capsule> [--fork <machineId>] [--repo <path>] [--path <subdir>] [--base <branch>]
               [--exclude <pattern>]... [--allow-ci] [--dry-run]
                                       open a pull request from a diff that passed verify
  purge --subject <hashedId>           erase every capsule about this subject
  sweep                                expire capsules past their TTL

--fake uses a simulated cluster (virtax/testing): nothing is booted.
Settings (environment): VIRTAX_API, VIRTAX_API_KEY, BUGFORK_APP_IMAGE, BUGFORK_REPLAY_IMAGES,
BUGFORK_INGEST_SECRET, BUGFORK_TOKEN, BUGFORK_DATA_DIR, BUGFORK_TTL_DAYS. More: infra/bootstrap-host.md.`;

async function serviceFor(config: Config, fake: boolean): Promise<{ service: BugforkService; stop: () => Promise<void> }> {
  if (!fake) {
    const service = new BugforkService(config, () => virtaxVm());
    return { service, stop: () => service.close() };
  }
  // Kept apart: what a simulated cluster made exists only while this process runs.
  const settings = { ...config, dataDir: join(config.dataDir, "fake"), appImage: config.appImage ?? "registry.invalid/ledgerly" };
  const { buggyApp, fakeCluster } = await import("./fake.ts");
  let service: BugforkService;
  const cluster = await fakeCluster(
    buggyApp((request) => {
      const path = new URL(request.url).pathname;
      return service.list().find((r) => r.bundle.trigger.path === path && r.bundle.trigger.method === request.method)?.bundle.error;
    }),
  );
  service = new BugforkService(settings, cluster.connect);
  console.log(red("SIMULATED CLUSTER (--fake): nothing is booted, timings are not Virtax timings."));
  return { service, stop: async () => { await service.close(); await cluster.control.close(); } };
}

async function openShell(service: BugforkService, id: string, removeAfter: boolean): Promise<void> {
  const { stdin, stdout } = process;
  if (!stdin.isTTY) throw new Error("open needs a terminal");
  const by = userInfo().username;
  const { machineId, ms } = await service.fork(id, "human", by);
  console.log(`${green("✓")} fork ${bold(machineId)} from the moment of failure\n${green(bigMs(ms))}\n`);
  const size = () => ({ columns: stdout.columns || 80, rows: stdout.rows || 24 });
  const shell = await service.shell(machineId, size(), by);
  const onInput = (data: Buffer) => void shell.write(data).catch(() => {});
  const onResize = () => void shell.resize(size()).catch(() => {});
  stdin.setRawMode(true);
  stdin.on("data", onInput);
  stdout.on("resize", onResize);
  try {
    await shell.write("cd /app\n");
    for await (const chunk of shell.output) stdout.write(chunk);
    await shell.exit;
  } finally {
    stdin.setRawMode(false);
    stdin.off("data", onInput);
    stdin.pause();
    stdout.off("resize", onResize);
    await shell.close().catch(() => {});
  }
  if (removeAfter) await service.remove(machineId, by);
  else console.log(`\nfork ${machineId} is still running. bugfork reset ${machineId} gives a fresh one.`);
}

async function main(argv: string[]): Promise<number> {
  // Its own options; with BUGFORK_API set it needs no local service at all.
  if (argv[0] === "pr" && !argv.includes("--help") && !argv.includes("-h")) {
    return prCommand(argv.slice(1), async () => {
      const { service, stop } = await serviceFor(loadConfig(), false);
      return { show: async (id) => service.show(id), verifiedDiff: (machine) => service.verifiedDiff(machine, userInfo().username), stop };
    });
  }
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      fake: { type: "boolean", default: false },
      replace: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      "accept-answer": { type: "boolean", default: false },
      rm: { type: "boolean", default: false },
      agent: { type: "boolean", default: false },
      by: { type: "string" },
      subject: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const [command, argument] = positionals;
  if (values.help || !command) {
    console.log(USAGE);
    return command || values.help ? 0 : 1;
  }
  const needs = (what: string) => {
    if (!argument) throw new ServiceError(400, `usage: bugfork ${command} <${what}>`);
    return argument;
  };
  const config = loadConfig();
  const { service, stop } = await serviceFor(config, values.fake);

  if (command === "serve") {
    const server = createApp(service);
    await new Promise<void>((resolve, reject) => server.once("error", reject).listen(config.port, config.host, resolve));
    process.send?.("listening");
    console.log(`Bugfork service on http://${config.host}:${config.port} (data in ${service.config.dataDir})`);
    if (!config.ingestSecret) console.log(red("BUGFORK_INGEST_SECRET is not set: ingest is refused"));
    if (!service.config.appImage && !service.config.replayImages.size) {
      console.log(red("Neither BUGFORK_APP_IMAGE nor BUGFORK_REPLAY_IMAGES is set: reproduce will fail"));
    }
    const commits = (process.env.BUGFORK_PREWARM_COMMITS ?? "").split(",").map((c) => c.trim()).filter(Boolean);
    if (!values.fake) void service.prewarm(commits);
    const sweep = () => {
      void service.sweep().catch((error) => console.error(`sweep: ${error.message}`));
      void service.resume().catch((error) => console.error(`resume: ${error.message}`));
    };
    sweep();
    const timer = setInterval(sweep, config.sweepSec * 1000);
    await new Promise<void>((done) => {
      process.once("SIGINT", () => done());
      process.once("SIGTERM", () => done());
    });
    clearInterval(timer);
    server.close();
    server.closeAllConnections();
    // A second signal ends it at once, pipelines and all.
    process.once("SIGINT", () => process.exit(130));
    await stop();
    return 0;
  }

  try {
    switch (command) {
      case "reproduce": {
        const bundle = JSON.parse(readFileSync(needs("bundle.json"), "utf8"));
        if (values.replace && service.store.get(bundle.id)) await service.discard(bundle.id);
        const { record, created } = service.ingest(bundle, bundle.signature, { alone: values.replace });
        if (!created) {
          throw new Error(record.id === bundle.id
            ? `${record.id} is stored already (status ${record.status}); use --replace to run it again`
            : `${record.id} took this failure (status ${record.status}, ${record.occurrences?.count} so far); use --replace to run it anyway`);
        }
        console.log(`\n${bold(record.id)}  ${record.bundle.app.name} @ ${record.bundle.app.commit}  ${record.bundle.error.name}\n`);
        const started = performance.now();
        const done = await service.reproduce(record.id, {
          start: (step) => console.log(dim(`… ${step}`)),
          done: (step) => console.log(renderStep(step)),
        });
        const total = performance.now() - started;
        const good = done.status === "captured";
        console.log(good ? green(bold(`SAME ERROR REPRODUCED. Point ${done.pointId}`)) : red(bold(`NOT REPRODUCED (${done.status})`)));
        console.log(`total\n${(good ? green : red)(bigMs(total))}`);
        if (good) {
          console.log(dim("… control runs"));
          await service.drain();
          console.log(renderNeeds(service.show(record.id)).join("\n"));
        }
        return good ? 0 : 2;
      }
      case "list": {
        const records = service.list();
        if (values.json) console.log(JSON.stringify(records, null, 2));
        else if (!records.length) console.log("no capsules");
        else for (const r of records) console.log(`${r.id}  ${r.status.padEnd(14)} ${r.bundle.app.name}@${r.bundle.app.commit}  ${r.bundle.error.name}  forks=${r.forks.length}${r.occurrences ? `  seen=${r.occurrences.count}` : ""}${r.needs ? `  ${NEEDS[r.needs.verdict]}` : ""}`);
        return 0;
      }
      case "show": {
        const record = service.show(needs("id"));
        service.store.audit({ actor: userInfo().username, action: "open", capsuleId: record.id, detail: "show" });
        console.log(values.json ? JSON.stringify(record, null, 2) : renderRecord(record));
        return 0;
      }
      case "open":
        await openShell(service, needs("id"), values.rm);
        return 0;
      case "fork": {
        const made = await service.fork(needs("id"), values.agent ? "agent" : "human", values.by ?? userInfo().username);
        console.log(`${made.machineId}\n${green(bigMs(made.ms))}`);
        return 0;
      }
      case "reset": {
        const made = await service.reset(needs("machineId"), values.by ?? userInfo().username);
        console.log(`${made.machineId}\n${green(bigMs(made.ms))}`);
        return 0;
      }
      case "verify": {
        const done = await service.verify(needs("machineId"), values.by ?? userInfo().username, undefined, values["accept-answer"]);
        console.log(renderVerification(done));
        return done.passed ? 0 : 2;
      }
      case "elsewhere": {
        const found = await service.elsewhere(needs("machineId"), values.by ?? userInfo().username);
        console.log(renderVariations(found).join("\n"));
        return found.every((v) => v.outcome === "works") ? 0 : 2;
      }
      case "purge": {
        if (!values.subject) throw new Error("usage: bugfork purge --subject <hashedId>");
        const result = await service.purge(values.subject, userInfo().username);
        console.log(`purged ${result.purged.length} capsule(s)${result.purged.map((id) => `\n  ${id}`).join("")}`);
        if (result.unlinked) console.log(`removed from the repeats of ${result.unlinked.length} capsule(s)${result.unlinked.map((id) => `\n  ${id}`).join("")}`);
        for (const f of result.failed) console.error(red(`could not remove all of ${f.id} (data erased; run purge again): ${f.error}`));
        return result.failed.length ? 1 : 0;
      }
      case "sweep": {
        const result = await service.sweep();
        console.log(`expired ${result.expired.length} capsule(s)`);
        for (const f of result.failed) console.error(red(`${f.id}: ${f.error}`));
        return result.failed.length ? 1 : 0;
      }
      default:
        console.error(USAGE);
        return 1;
    }
  } finally {
    await stop();
  }
}

main(process.argv.slice(2)).then(
  (code) => (process.exitCode = code),
  (error) => {
    console.error(red(error instanceof Error ? error.message : String(error)));
    process.exit(1);
  },
);
