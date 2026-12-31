// Saves an appointment. The form sends the time as the user's language writes it.
import { DateTime, Settings } from "luxon";
import { serve } from "/opt/capsule/service.mjs";

Settings.throwOnInvalid = true;

serve({ name: "appointments", keep: ["body.when", "body.locale"] }, {
  "POST /appointments": async ({ body }) =>
    ({ at: DateTime.fromFormat(body.when, "dd-MM-yyyy hh:mm a", { locale: body.locale, zone: "Asia/Kolkata" }).toISO() }),
});
