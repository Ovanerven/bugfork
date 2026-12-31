// The day a report is for, in the user's time zone.
import dayjs from "dayjs";
import timezone from "dayjs/plugin/timezone.js";
import utc from "dayjs/plugin/utc.js";
import { serve } from "/opt/capsule/service.mjs";

dayjs.extend(utc);
dayjs.extend(timezone);

serve({ name: "reports", keep: ["query.at", "query.zone"] }, {
  "GET /report": async ({ query }) => ({ start: dayjs.utc(query.at).tz(query.zone).startOf("day").toISOString() }),
});
