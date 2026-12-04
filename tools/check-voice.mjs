// Runs the real Kokoro voice in Chrome against a served copy of the app: chooses it in the settings,
// has the test line read, and fails unless sound that is not silence comes out, first with the
// network on (the first run downloads the voice model, about 110 MB) and then again after a reload
// with the network off. It says nothing about how the voice sounds or how an iPhone copes.
//
// Usage: node tools/check-voice.mjs <url ending in /> [--profile <folder>] [--expect-cached]
//   --profile        keep the browser's data in this folder, so a later run starts from the same data
//   --expect-cached  fail if the voice model is fetched from the network again
import { chromium } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const url = args.find((arg) => /^https?:/.test(arg));
if (!url?.endsWith("/")) throw new Error("usage: node tools/check-voice.mjs <url ending in /> [--profile <folder>] [--expect-cached]");
const profile = args.includes("--profile") ? args[args.indexOf("--profile") + 1] : mkdtempSync(join(tmpdir(), "speaking-app-voice-"));
const expectCached = args.includes("--expect-cached");
const problems = [];

const context = await chromium.launchPersistentContext(profile, { channel: "chrome", headless: true, viewport: { width: 390, height: 844 } });
// Notes every clip the page plays: how long it is and how loud (silence has a level of 0).
await context.addInitScript(() => {
  window.played = [];
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...rest) {
    const samples = this.buffer.getChannelData(0);
    let sum = 0;
    for (const sample of samples) sum += sample * sample;
    window.played.push({ seconds: this.buffer.duration, level: Math.sqrt(sum / samples.length) });
    return start.apply(this, rest);
  };
});
const page = context.pages()[0] ?? (await context.newPage());
let modelFetches = 0;
page.on("response", (response) => {
  if (response.url().includes(".onnx")) modelFetches += 1;
});
page.on("pageerror", (error) => problems.push(`page error: ${error.message}`));

// Has the test line read and waits for the sound, printing what the app says while it waits.
async function listen(label, timeout) {
  const started = Date.now();
  await page.getByRole("button", { name: "试听" }).click();
  let said = "";
  while ((await page.evaluate(() => window.played.length)) === 0) {
    const notice = await page.evaluate(() => document.getElementById("notice").textContent);
    const shown = notice.replace(/\d+%/, (percent) => `${Math.floor(parseInt(percent, 10) / 25) * 25}%`); // one line per quarter
    if (shown !== said) console.log(`  ${((Date.now() - started) / 1000).toFixed(0)} s: ${notice || "(no notice)"}`);
    said = shown;
    if (notice && !notice.startsWith("正在")) return problems.push(`${label}: the app said "${notice}"`);
    if (Date.now() - started > timeout) return problems.push(`${label}: no sound after ${timeout / 1000} s`);
    await page.waitForTimeout(500);
  }
  const [clip] = await page.evaluate(() => window.played);
  console.log(`${label}: sound after ${((Date.now() - started) / 1000).toFixed(1)} s, ${clip.seconds.toFixed(1)} s long, level ${clip.level.toFixed(3)}`);
  if (clip.seconds < 1 || clip.level < 0.01) problems.push(`${label}: the clip is too short or silent`);
}

try {
  await page.goto(`${url}#/settings`);
  await page.getByLabel("朗读方式").selectOption("kokoro");
  await page.getByLabel("朗读方式").blur();
  await listen("network on", 15 * 60 * 1000);
  console.log(modelFetches ? "the voice model was fetched from the network" : "the voice model was already on the device");
  if (expectCached && modelFetches > 0) problems.push("the voice model was fetched again although it should already be on the device");

  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 30000 }).catch(() => problems.push("the page is not controlled by its service worker"));
  await context.setOffline(true);
  await page.reload();
  await settingsCameUp();
  await listen("network off", 3 * 60 * 1000);
  console.log(`kept on the device: ${(await page.evaluate(() => caches.keys())).join(", ")}`);
} finally {
  await context.close();
}

// After a reload with no network the settings screen must still come up with Kokoro chosen.
async function settingsCameUp() {
  await page.getByLabel("朗读方式").waitFor({ timeout: 30000 });
  if ((await page.getByLabel("朗读方式").inputValue()) !== "kokoro") problems.push("the choice of Kokoro was not kept across a reload");
}

if (problems.length) {
  console.error(problems.map((problem) => `FAILED: ${problem}`).join("\n"));
  process.exit(1);
}
console.log(`voice check passed for ${url} (browser data in ${profile})`);
