// A price service with tracing on.
import tracer from "dd-trace";
import { serve } from "/opt/capsule/service.mjs";

tracer.init({ startupLogs: false, plugins: false });

serve({ name: "prices", keep: ["query.item"] }, {
  "GET /price": async ({ query }) => tracer.trace("price.lookup", { resource: query.item }, () => ({ item: query.item, cents: 1299 })),
});
