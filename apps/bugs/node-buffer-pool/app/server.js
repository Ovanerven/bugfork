// Receives sensor readings: 32-bit floats, base64-encoded.
import { serve } from "/opt/capsule/service.mjs";

serve({ name: "sensors", keep: ["body.sensor", "body.count", "body.samples"] }, {
  "POST /readings": async ({ body }) => {
    const bytes = Buffer.from(body.samples, "base64");
    const values = new Float32Array(bytes.buffer, bytes.byteOffset);
    let sum = 0;
    for (let i = 0; i < body.count; i++) sum += values[i];
    return { sensor: body.sensor, average: sum / body.count };
  },
});
