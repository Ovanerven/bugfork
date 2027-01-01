// A simulated cluster for tests and local development: virtax/testing's control plane, with `exec`
// answering as a capsule-ready app would. Nothing is booted and no code runs.
import { REPLAY, type CapsuleError } from "@bugfork/contract";
import { control, type Control, type ControlOptions, type FakeExec, type FakeRan } from "virtax/testing";
import type { GuestRequest, GuestResponse } from "./guest.ts";
import { virtaxVm, type Vm } from "./vm.ts";

export interface FakeApp {
  /** Answers each request the service makes of the app. */
  request?(request: GuestRequest, machineId: string): Partial<GuestResponse> | undefined;
  /** Answers every other command. */
  command?(exec: FakeExec): FakeRan | undefined;
}

/** An app that has the bug: the trigger answers 500 with the fingerprint of the error `expected` names. */
export function buggyApp(expected: (request: GuestRequest) => CapsuleError | undefined): FakeApp {
  return {
    request(request) {
      if (request.role === "health") return { body: JSON.stringify({ ok: true }) };
      if (request.role !== "trigger") return { body: JSON.stringify({ ok: true }) };
      const error = expected(request);
      if (!error) return { body: JSON.stringify({ ok: true }) };
      return { status: 500, headers: { [REPLAY.fingerprintHeader]: error.fingerprint }, body: JSON.stringify({ error: error.name }) };
    },
  };
}

export async function fakeCluster(app: FakeApp, options: ControlOptions = {}): Promise<{ control: Control; connect: () => Promise<Vm> }> {
  const cluster = await control({
    ...options,
    exec(exec) {
      const [program, flag] = exec.command;
      if (program === "node" && flag === "-e" && exec.input.length) {
        const request = JSON.parse(Buffer.from(exec.input).toString("utf8")) as GuestRequest & { requests?: GuestRequest[] };
        const ask = (one: GuestRequest): GuestResponse => ({ status: 200, headers: {}, body: "", ...app.request?.(one, exec.machine) });
        if (request.requests) return { output: JSON.stringify(request.requests.map(ask).map((a) => [a.status, a.headers[REPLAY.fingerprintHeader]])), code: 0 };
        const answer = ask(request);
        return { output: JSON.stringify(answer), code: 0 };
      }
      return app.command?.(exec) ?? { output: `(simulated) ${exec.command.join(" ")}\n`, code: 0 };
    },
  });
  return { control: cluster, connect: () => virtaxVm({ endpoint: "127.0.0.1", apiKey: "fake" }) };
}
