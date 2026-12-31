// Imports a list of addresses, one per line.
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { serve } from "/opt/capsule/service.mjs";

serve({ name: "importer", keep: ["body.lines"] }, {
  "POST /import": async ({ body }) => {
    let rows = 0;
    for await (const line of createInterface({ input: Readable.from([body.lines]) })) if (line) rows++;
    return { rows };
  },
});
