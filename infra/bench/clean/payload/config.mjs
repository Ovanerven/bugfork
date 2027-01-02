import { postgresAdapter } from "@payloadcms/db-postgres";
import { buildConfig } from "payload";

const anyone = () => true;

export default buildConfig({
  secret: process.env.PAYLOAD_SECRET,
  telemetry: false,
  db: postgresAdapter({ pool: { connectionString: process.env.DATABASE_URL } }),
  collections: [{
    slug: "tasks",
    orderable: true,
    access: { read: anyone, create: anyone, update: anyone },
    fields: [{ name: "title", type: "text" }],
  }],
});
