import { expect, it } from "vitest";
import { control } from "virtax/testing";
import { virtaxVm } from "../src/vm.ts";

// Without a scripted `exec`, the fake control plane answers a terminal like a tiny shell.
it("opens an interactive shell in a machine", async () => {
  const cluster = await control();
  const vm = await virtaxVm({ endpoint: "127.0.0.1", apiKey: "fake" });
  const image = await vm.image("registry.invalid/app:1");
  const id = await vm.create({ name: "m", image, cpus: 1, memoryMiB: 1024, env: {}, labels: {} });
  await vm.waitRunning(id);
  const shell = await vm.shell(id, { columns: 80, rows: 24 });
  await shell.write("echo hello\nexit\n");
  let out = "";
  for await (const chunk of shell.output) out += new TextDecoder().decode(chunk);
  expect(out).toContain("hello");
  expect(await shell.exit).toEqual({ code: 0 });
  await vm.close();
  await cluster.close();
});
