// The part of LobeHub's middleware that picks a light or dark page: day or night in the visitor's country.
import { serve } from "/opt/capsule/service.mjs";
import { parseDefaultThemeFromCountry } from "./packages/lobehub/geo.js";

serve({ name: "chat-page", keep: ["headers.cf-ipcountry"] }, {
  "GET /": async ({ headers }) => ({ theme: parseDefaultThemeFromCountry({ headers: new Headers(headers) }) }),
});
