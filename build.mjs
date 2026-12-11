// Bundles src/ into site/ and stamps the service worker so each build replaces the cached shell.
import { build } from "esbuild";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";

const shared = { bundle: true, format: "esm", target: ["safari16", "chrome110"], minify: true, logLevel: "warning" };
await build({ ...shared, entryPoints: ["src/main.js"], outfile: "site/app.js" });
// The voice engine is a separate file: it is large and only loaded when the Kokoro voice is used.
await build({
  ...shared,
  entryPoints: ["src/voice-worker.js"],
  outfile: "site/voice-worker.js",
  alias: { path: "./src/node-stub.js", "fs/promises": "./src/node-stub.js" },
});
// So is the engine that takes down recordings, loaded when the first one is made.
await build({ ...shared, entryPoints: ["src/listen-worker.js"], outfile: "site/listen-worker.js" });
// The piece of the recorder that the browser runs on its audio thread, which takes a file of its own.
await build({ ...shared, entryPoints: ["src/record-worklet.js"], outfile: "site/record-worklet.js" });

// The engine's runtime files must be the ones its library was built against, so they are copied
// from that library and cached on the device under its version.
const engine = "node_modules/@huggingface/transformers";
const { version } = JSON.parse(await readFile(`${engine}/package.json`, "utf8"));
await mkdir("site/ort", { recursive: true });
for (const file of ["ort-wasm-simd-threaded.jsep.mjs", "ort-wasm-simd-threaded.jsep.wasm"]) {
  await copyFile(`${engine}/dist/${file}`, `site/ort/${file}`);
}

const stamp = new Date().toISOString().replace(/[^0-9]/g, "").slice(0, 14);
const worker = await readFile("src/sw.js", "utf8");
await writeFile("site/sw.js", worker.replace("__BUILD__", stamp).replace("__ENGINE__", version));
console.log("built site/app.js, site/voice-worker.js, site/listen-worker.js, site/ort/ and site/sw.js");
