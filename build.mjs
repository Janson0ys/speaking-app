// Bundles src/ into site/app.js and stamps the service worker so each build replaces the cached shell.
import { build } from "esbuild";
import { readFile, writeFile } from "node:fs/promises";

await build({
  entryPoints: ["src/main.js"],
  bundle: true,
  format: "esm",
  target: ["safari16", "chrome110"],
  minify: true,
  outfile: "site/app.js",
  logLevel: "warning",
});
const worker = await readFile("src/sw.js", "utf8");
await writeFile("site/sw.js", worker.replace("__BUILD__", new Date().toISOString().replace(/[^0-9]/g, "").slice(0, 14)));
console.log("built site/app.js and site/sw.js");
