// Renders a sign-in page on the server. The page code loads with the first visit.
import { createRequire } from "node:module";
import { serve } from "/opt/capsule/service.mjs";

const require = createRequire(import.meta.url);

serve({ name: "website", settings: ["NEXTAUTH_URL", "VERCEL_URL"] }, {
  "GET /sign-in": async () => {
    const { createElement } = require("react");
    const { renderToString } = require("react-dom/server");
    const { SessionProvider } = require("next-auth/react");
    return renderToString(createElement(SessionProvider, { session: null }, "Sign in"));
  },
});
