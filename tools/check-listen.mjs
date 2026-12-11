// Runs the real Whisper model in Chrome against a served copy of the app, end to end: sentences are
// spoken by the app's own Kokoro voice, played into Chrome as the microphone, recorded with the
// app's record button, and what lands in the answer box is compared with what was said. The first
// run downloads both models (about 110 MB and 80 MB). The model service that writes the practice
// questions is stood in for; nothing here needs a key.
// It tells whether recording, decoding and recognition work together and how long recognition
// takes on this computer. A clear computer voice is easy to understand: it says little about a
// person's accent, and nothing about an iPhone.
//
// Usage: node tools/check-listen.mjs <url ending in /> [--profile <folder>]
//   --profile  keep the browser's data in this folder, so a later run does not download the models again
import { chromium } from "@playwright/test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chunks } from "../src/speech.js";

const args = process.argv.slice(2);
const url = args.find((arg) => /^https?:/.test(arg));
if (!url?.endsWith("/")) throw new Error("usage: node tools/check-listen.mjs <url ending in /> [--profile <folder>]");
const profile = args.includes("--profile") ? args[args.indexOf("--profile") + 1] : mkdtempSync(join(tmpdir(), "speaking-app-listen-"));
const sounds = join(profile, "said"); // the spoken sentences are kept with the browser's data, and made once
mkdirSync(sounds, { recursive: true });
const problems = [];

// Answers a learner might give, from a few seconds to over a minute. The model takes in half a
// minute at once, so the long ones show whether the stretches are joined without a seam.
const SAID = [
  "I was out of my depth when I first moved here.",
  "Last year I was out of my depth with driving, but after a month I got the hang of it.",
  "When I started my first job I was completely out of my depth. Everyone spoke so fast in the meetings and I could not keep up. " +
    "My manager told me to stick with it, so I wrote down every new word and looked it up at night. After a few weeks I finally got the hang of it.",
  "I think the hardest skill I have ever learned is cooking. When I moved to Sydney I could not even boil an egg, and I ordered takeaway almost every day. " +
    "Then my flatmate showed me one simple recipe and told me to stick with it until I could make it with my eyes closed. " +
    "It did not happen overnight. I burned the rice twice and I set off the smoke alarm once. But little by little I got the hang of it, " +
    "and now cooking dinner is second nature to me. Last weekend I even cooked for six friends, and nobody complained.",
  "The first time I drove in Sydney I was out of my depth. In my country we drive on the right, so everything felt backwards, and I kept reaching for the door when I wanted to change gear. " +
    "My instructor was very patient. He told me not to look at my hands and to keep my eyes far down the road. We practised the same three streets again and again for two weeks. " +
    "Roundabouts were the worst part, because I never knew when it was my turn to go. One morning it suddenly made sense, and I drove through four of them without stopping to think. " +
    "I passed my test in November, and I still remember how proud I felt when the examiner said I could keep driving.",
  "If a friend asked me how to learn a language, I would tell them three things. First, do a little every day, because twenty minutes every day is better than three hours once a week. " +
    "Second, do not wait until you feel ready before you start speaking. I waited for two years and it was a big mistake. You will sound strange at first, and that is completely fine. " +
    "Third, find something you really enjoy and do it in that language. For me it was cooking videos. I watched them every night and wrote down the phrases I liked. " +
    "After a few months I noticed that I was using those phrases without thinking about them. It takes a long time to get the hang of a language, but if you stick with it, " +
    "one day you will order a coffee or answer the phone and realise that it has become second nature. That day makes all the work worth it.",
];
const VOICE = "af_heart";
const QUESTION = "Tell me about a skill that felt impossible at first.";
const CLAUDE = "https://api.anthropic.com/v1/messages";
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET, POST, OPTIONS" };
const BACKUP = JSON.stringify({
  app: "speaking-app",
  version: 1,
  materials: [
    {
      id: "check",
      title: "Listening check",
      text: "A transcript.",
      createdAt: "2026-12-01T00:00:00.000Z",
      expressions: [{ id: "e1", phrase: "out of my depth", meaning_zh: "力不从心", usage_zh: "说应付不来。", example: SAID[0], everyday: true, card: null }],
    },
  ],
});

// Two ways of writing a word down that are both right count as the same word.
const SAME = { practised: "practiced", realise: "realize", twenty: "20" };
const words = (text) => text.toLowerCase().replace(/[^a-z0-9' ]/g, " ").split(/\s+/).filter(Boolean).map((word) => SAME[word] ?? word);

// How many words would have to be changed, added or dropped to turn one text into the other.
function wordsWrong(said, heard) {
  const [a, b] = [words(said), words(heard)];
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] !== b[j - 1]));
    row = next;
  }
  return row[b.length];
}

// Where the spoken form of a sentence is kept; a changed sentence or voice gets another file.
const kept = (i) => {
  let sum = 0;
  for (const letter of VOICE + SAID[i]) sum = (sum * 31 + letter.charCodeAt(0)) >>> 0;
  return join(sounds, `said-${i + 1}-${sum.toString(16)}.wav`);
};
const secondsOf = (path) => {
  const wav = readFileSync(path);
  return (wav.length - 44) / 2 / wav.readUInt32LE(24);
};

// A recording as Chrome's stand-in microphone wants it: a WAV file, with a second of silence at each end.
function wavFile(path, samples, rate) {
  const quiet = rate;
  const wav = Buffer.alloc(44 + (samples.length + 2 * quiet) * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(1, 22); // one channel
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  samples.forEach((sample, i) => wav.writeInt16LE(sample, 44 + (quiet + i) * 2));
  writeFileSync(path, wav);
}

const open = (microphone = []) =>
  chromium.launchPersistentContext(profile, {
    channel: "chrome",
    headless: true,
    viewport: { width: 390, height: 844 },
    permissions: ["microphone"],
    args: microphone,
  });

async function withPage(microphone, work) {
  const context = await open(microphone);
  const page = context.pages()[0] ?? (await context.newPage());
  page.on("pageerror", (error) => problems.push(`page error: ${error.message}`));
  await page.route(CLAUDE, (route) =>
    route.request().method() === "OPTIONS"
      ? route.fulfill({ status: 204, headers: CORS })
      : route.fulfill({
          status: 200,
          headers: CORS,
          json: { id: "msg_check", type: "message", role: "assistant", model: "check", content: [{ type: "text", text: JSON.stringify({ questions: [QUESTION] }) }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } },
        }),
  );
  try {
    return await work(page);
  } finally {
    await context.close();
  }
}

// ---------- 1. the sentences, spoken by the app's Kokoro voice ----------
const started = Date.now();
const toSay = SAID.map((_, i) => i).filter((i) => !existsSync(kept(i)));
const spoken = await withPage([], async (page) => {
  await page.goto(`${url}#/settings`);
  await page.getByLabel("Claude 密钥").fill("check-only-not-a-key");
  await page.getByLabel("Claude 密钥").blur();
  await page.locator("#backup").fill(BACKUP); // importing it again on a later run changes nothing
  await page.getByRole("button", { name: "导入" }).click();
  return page.evaluate(
    async ({ texts, voice }) => {
      const engine = new Worker("./voice-worker.js", { type: "module" });
      const say = (id, text) =>
        new Promise((resolve, reject) => {
          const hear = ({ data }) => {
            if (data.id !== id) return;
            engine.removeEventListener("message", hear);
            if (data.failed) reject(new Error(`the voice engine failed to ${data.failed}`));
            else resolve(data);
          };
          engine.addEventListener("message", hear);
          engine.postMessage({ id, text, voice, speed: 1 });
        });
      const out = [];
      let id = 0;
      for (const pieces of texts) {
        const made = [];
        for (const piece of pieces) made.push(await say((id += 1), piece));
        const samples = new Int16Array(made.reduce((length, clip) => length + clip.samples.length, 0));
        let at = 0;
        for (const clip of made) for (const sample of clip.samples) samples[at++] = Math.max(-1, Math.min(1, sample)) * 32767;
        out.push({ rate: made[0].rate, samples: Array.from(samples) });
      }
      engine.terminate();
      return out;
    },
    { texts: toSay.map((i) => chunks(SAID[i])), voice: VOICE },
  );
});
spoken.forEach(({ samples, rate }, n) => wavFile(kept(toSay[n]), samples, rate));
const clips = SAID.map((_, i) => ({ path: kept(i), seconds: secondsOf(kept(i)) }));
console.log(`${toSay.length} of ${SAID.length} sentences spoken by Kokoro in ${((Date.now() - started) / 1000).toFixed(0)} s; with a second of silence at each end they last ${clips.map((clip) => `${clip.seconds.toFixed(1)} s`).join(", ")}`);

// ---------- 2. each one recorded through the app and taken down by Whisper ----------
const recordButton = (page) => page.locator("button.record");
const status = (page) => page.evaluate(() => document.getElementById("notice").textContent);

async function reachTheAnswerBox(page) {
  await page.goto(`${url}#/`);
  await page.getByRole("link", { name: "Listening check" }).click();
  await page.getByRole("button", { name: "练习选中的 1 个" }).click();
  await page.getByRole("button", { name: "出题" }).click();
  await page.getByRole("button", { name: QUESTION }).click();
  await recordButton(page).waitFor();
}

// The first tap ever downloads the model; says how long that took.
async function fetchTheModel(page) {
  if (await page.evaluate(() => localStorage.getItem("whisper-ready") === "1")) return console.log("the listening model was already on the device");
  const began = Date.now();
  await recordButton(page).click();
  let shown = "";
  while ((await recordButton(page).textContent()) !== "录音" || !(await status(page))) {
    const notice = (await status(page)).replace(/\d+%/, (percent) => `${Math.floor(parseInt(percent, 10) / 25) * 25}%`); // one line per quarter
    if (notice !== shown) console.log(`  ${((Date.now() - began) / 1000).toFixed(0)} s: ${notice || "(no notice)"}`);
    shown = notice;
    if (Date.now() - began > 15 * 60 * 1000) throw new Error("the listening model was not ready after 15 minutes");
    await page.waitForTimeout(500);
  }
  const said = await status(page);
  if (said !== "识别模型已下载。点“录音”开始说。") throw new Error(`fetching the listening model ended with "${said}"`);
  console.log(`listening model downloaded and loaded in ${((Date.now() - began) / 1000).toFixed(1)} s`);
}

let speech = 0;
let waited = 0;
let wrong = 0;
let total = 0;
for (const [i, clip] of clips.entries()) {
  await withPage(["--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${clip.path}%noloop`], async (page) => {
    await reachTheAnswerBox(page);
    if (i === 0) await fetchTheModel(page);
    await recordButton(page).click();
    await page.waitForFunction(() => document.querySelector("button.record").textContent.startsWith("停止"), null, { timeout: 30000 });
    await page.waitForTimeout(clip.seconds * 1000 + 500);
    const stopped = Date.now();
    await recordButton(page).click();
    await page.waitForFunction(() => document.querySelector("button.record").textContent === "录音", null, { timeout: 10 * 60 * 1000 });
    const took = (Date.now() - stopped) / 1000;
    const heard = await page.getByLabel("你的回答").inputValue();
    const notice = await status(page);
    const missed = wordsWrong(SAID[i], heard);
    console.log(`\nclip ${i + 1}: ${(clip.seconds - 2).toFixed(1)} s of speech, text after ${took.toFixed(1)} s, ${missed} of ${words(SAID[i]).length} words wrong`);
    console.log(`  said:  ${SAID[i]}`);
    console.log(`  heard: ${heard || `(nothing; the app said "${notice}")`}`);
    speech += clip.seconds - 2;
    waited += took;
    wrong += missed;
    total += words(SAID[i]).length;
    if (!heard) problems.push(`clip ${i + 1}: nothing was taken down; the app said "${notice}"`);
    else if (missed / words(SAID[i]).length > 0.15) problems.push(`clip ${i + 1}: ${missed} of ${words(SAID[i]).length} words wrong`);
    if (i === clips.length - 1) console.log(`\nkept on the device: ${(await page.evaluate(() => caches.keys())).join(", ")}`);
  });
}
console.log(`\nin all: ${speech.toFixed(0)} s of speech taken down in ${waited.toFixed(1)} s of waiting, ${wrong} of ${total} words wrong`);

if (problems.length) {
  console.error(problems.map((problem) => `FAILED: ${problem}`).join("\n"));
  process.exit(1);
}
console.log(`listening check passed for ${url} (browser data in ${profile})`);
