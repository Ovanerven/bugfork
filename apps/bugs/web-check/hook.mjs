// Runs once, in the image build. Astro answers 500 without logging the error, so this adds the Bugfork call there.
import { readFileSync, writeFileSync } from "node:fs";

function change(file, from, to) {
  const text = readFileSync(file, "utf8");
  if (text.split(from).length !== 2) throw new Error(`${file}: expected one ${from}`);
  writeFileSync(file, text.replace(from, () => to));
}
change("node_modules/@astrojs/node/dist/serve-app.js", "} catch (err) {", "} catch (err) {\n      globalThis.bugforkCapture?.(err, req, res);");
change("server.js", "const app = express();", `const app = express();
app.use((await import('/opt/capsule/bug.mjs')).capture());`);
