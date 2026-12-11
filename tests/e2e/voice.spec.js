// Read-aloud through the Kokoro engine and through Azure's speech service. Both are stood in for
// here: these tests guard what the app asks for, what it plays and what it tells the user. They do
// not prove that the real engine runs on a device or that the real service accepts the request, and
// they say nothing about how a voice sounds.
import { expect, test } from "@playwright/test";
import { APP, shot, watchConsole } from "./helpers.js";

test.use({ serviceWorkers: "block" });

const AZURE = "https://australiaeast.tts.speech.microsoft.com/cognitiveservices/v1";
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "POST" };
const LINE = "This is how fast I will read to you.";

// Speaks the engine's messages (see src/voice-worker.js): a tenth of a second of silence for every
// piece of text, after a model download that is reported once, part-way. Asked only to load, it says it has.
const ENGINE = `
  let first = true;
  self.onmessage = ({ data }) => {
    if (data.warm) return self.postMessage({ id: data.id });
    const reply = () => {
      const samples = new Float32Array(2400);
      self.postMessage({ id: data.id, samples, rate: 24000 }, [samples.buffer]);
    };
    if (!first) return reply();
    first = false;
    self.postMessage({ progress: 40 });
    setTimeout(reply, 600);
  };
`;
const ENGINE_WITHOUT_ITS_MODEL = `self.onmessage = ({ data }) => self.postMessage({ id: data.id, failed: "load" });`;
// Loads when asked to, and never gets to the end of a line.
const ENGINE_STUCK_ON_A_LINE = `self.onmessage = ({ data }) => data.warm && self.postMessage({ id: data.id });`;

// Three sentences, too long to be made in one go.
const FIRST = "I was out of my depth when I first moved here.";
const REST = "It took me a month to get the hang of the buses, the shops and the way people talk. Now I feel at home.";
const BACKUP = JSON.stringify({
  app: "speaking-app",
  version: 1,
  materials: [
    {
      id: "m1",
      title: "搬家的故事",
      text: "A transcript.",
      createdAt: "2026-12-01T00:00:00.000Z",
      expressions: [{ id: "e1", phrase: "out of my depth", meaning_zh: "力不从心", usage_zh: "说应付不来。", example: `${FIRST} ${REST}`, everyday: true, card: null }],
    },
  ],
});

// The same material with twelve lines to read, each short enough to be made in one go.
const TWELVE = Array.from({ length: 12 }, (_, i) => `Here is example number ${i + 1}.`);
const BACKUP_WITH_TWELVE_LINES = (() => {
  const backup = JSON.parse(BACKUP);
  const [expression] = backup.materials[0].expressions;
  backup.materials[0].expressions = TWELVE.map((example, i) => ({ ...expression, id: `e${i}`, phrase: `phrase ${i}`, example }));
  return JSON.stringify(backup);
})();

// A tenth of a second of silence as a WAV file: something the browser can decode and play.
function shortClip() {
  const samples = 800;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(1, 22); // one channel
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(16000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(samples * 2, 40);
  return wav;
}

// Records what the page reads aloud and how: `spoken` through the built-in voice, `played` as audio
// it was given (when each clip starts and how long it is), `asked` as requests to the Kokoro engine.
async function listen(page) {
  await page.addInitScript(() => {
    window.spoken = [];
    window.played = [];
    window.asked = [];
    window.speechSynthesis.speak = (utterance) => window.spoken.push(utterance.text);
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (at = 0, ...rest) {
      window.played.push({ at, length: this.buffer.duration });
      return start.call(this, at, ...rest);
    };
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, ...rest) {
      window.asked.push(message);
      return post.call(this, message, ...rest);
    };
  });
}

const heard = (page) => page.evaluate(() => ({ spoken: window.spoken, played: window.played, asked: window.asked }));
const clipsPlayed = (page) => page.evaluate(() => window.played.length);

// Returns a count of how many times the page started the engine.
async function standInForEngine(page, script) {
  const engine = { starts: 0 };
  await page.unroute("**/voice-worker.js");
  await page.route("**/voice-worker.js", (route) => {
    engine.starts += 1;
    return route.fulfill({ contentType: "text/javascript", body: script });
  });
  return engine;
}

const asked = (page) => page.evaluate(() => window.asked);
const remembered = (page, key) => page.evaluate((name) => localStorage.getItem(name), key);

async function chooseKokoro(page) {
  await page.goto(`${APP}/#/settings`);
  await page.getByLabel("朗读方式").selectOption({ label: "Kokoro（本机运行）" });
}

async function bringInTheMaterial(page, backup = BACKUP) {
  await page.locator("#backup").fill(backup);
  await page.getByRole("button", { name: "导入" }).click();
  await expect(page.getByRole("status")).toHaveText("已导入 1 份素材。");
}

async function openTheMaterial(page) {
  await page.getByRole("link", { name: "素材", exact: true }).click();
  await page.getByRole("link", { name: "搬家的故事" }).click();
}

const readTheExample = (page) => page.locator("p.speakable", { hasText: FIRST }).getByRole("button", { name: "朗读" }).click();

async function standInForAzure(page, status = 200) {
  const sent = [];
  await page.route(AZURE, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    sent.push({ headers: request.headers(), body: request.postData() });
    if (status !== 200) return route.fulfill({ status, headers: CORS });
    await route.fulfill({ status: 200, headers: { ...CORS, "content-type": "audio/mpeg" }, body: shortClip() });
  });
  return sent;
}

async function fillIn(page, label, value) {
  await page.getByLabel(label).fill(value);
  await page.getByLabel(label).blur();
}

const listenButton = (page) => page.getByRole("button", { name: "试听" });

// ---------- Kokoro, on this device ----------
test("with Kokoro chosen a line is made on this device in the chosen voice, the first wait is explained, and a line read again is not made twice", async ({ page }) => {
  const errors = watchConsole(page);
  await listen(page);
  await standInForEngine(page, ENGINE);
  await page.goto(`${APP}/#/settings`);

  // Until another way is chosen the built-in voice reads, and only its list is on show.
  await expect(page.getByLabel("系统声音")).toBeVisible();
  await expect(page.getByLabel("Kokoro 声音")).toBeHidden();
  await listenButton(page).click();
  await expect.poll(() => page.evaluate(() => window.spoken)).toEqual([LINE]);

  await page.getByLabel("朗读方式").selectOption({ label: "Kokoro（本机运行）" });
  await expect(page.getByLabel("系统声音")).toBeHidden();
  await page.getByLabel("Kokoro 声音").selectOption({ label: "Bella（美音，女）" });
  await shot(page, "14-kokoro-settings");

  await listenButton(page).click();
  await expect(page.getByRole("status")).toHaveText("正在下载声音模型 40%，只需下载一次。");
  await expect(listenButton(page)).toBeDisabled();
  await expect.poll(() => clipsPlayed(page)).toBe(1);
  await expect(page.getByRole("status")).toBeHidden();
  await expect(listenButton(page)).toBeEnabled();
  expect((await heard(page)).asked).toEqual([{ id: 1, text: LINE, voice: "af_bella", speed: 0.9 }]);

  await listenButton(page).click();
  await expect.poll(() => clipsPlayed(page)).toBe(2);
  const all = await heard(page);
  expect(all.asked).toHaveLength(1);
  expect(all.played[0].length).toBeCloseTo(0.1);
  expect(all.spoken).toEqual([LINE]); // the built-in voice stayed out of it

  // The choice is kept on this device.
  await page.reload();
  await expect(page.getByLabel("朗读方式")).toHaveValue("kokoro");
  await expect(page.getByLabel("Kokoro 声音")).toHaveValue("af_bella");
  expect(errors).toEqual([]);
});

test("a text too long for one go is made a sentence or two at a time and played back to back", async ({ page }) => {
  await listen(page);
  await standInForEngine(page, ENGINE);
  await page.goto(`${APP}/#/settings`);
  await page.getByLabel("朗读方式").selectOption({ label: "Kokoro（本机运行）" });
  await page.locator("#backup").fill(BACKUP);
  await page.getByRole("button", { name: "导入" }).click();
  await page.getByRole("link", { name: "素材" }).click();
  await page.getByRole("link", { name: "搬家的故事" }).click();

  await page.locator("p.speakable", { hasText: FIRST }).getByRole("button", { name: "朗读" }).click();
  await expect.poll(() => clipsPlayed(page)).toBe(2);
  const { asked, played } = await heard(page);
  expect(asked.map((request) => request.text)).toEqual([FIRST, REST]);
  expect(played[1].at).toBeGreaterThanOrEqual(played[0].at + played[0].length); // the second waits for the first to end
});

test("when the voice model cannot be loaded that is explained, and nothing is played", async ({ page }) => {
  await listen(page);
  await standInForEngine(page, ENGINE_WITHOUT_ITS_MODEL);
  await page.goto(`${APP}/#/settings`);
  await page.getByLabel("朗读方式").selectOption({ label: "Kokoro（本机运行）" });

  await listenButton(page).click();
  await expect(page.getByRole("status")).toHaveText("声音模型没能载入，请连上网络后再试；一直不行就在“设置”里换一种朗读方式。");
  await expect(listenButton(page)).toBeEnabled();
  expect((await heard(page)).played).toEqual([]);
});

// ---------- Kokoro, working ahead of the taps ----------
test("where Kokoro has run before, opening the app loads the voice and a screen's lines are made before anyone taps, so a tap plays at once", async ({ page }) => {
  await listen(page);
  await standInForEngine(page, ENGINE);
  // First visit: choose Kokoro, hear it once, bring in a material.
  await chooseKokoro(page);
  await listenButton(page).click();
  await expect.poll(() => clipsPlayed(page)).toBe(1);
  await bringInTheMaterial(page);

  // A later visit.
  await page.reload();
  await expect.poll(() => asked(page)).toEqual([{ id: 1, warm: true, quiet: true }]);
  await openTheMaterial(page);
  await expect.poll(() => asked(page).then((all) => all.slice(1).map((request) => [request.text, request.quiet]))).toEqual([
    [FIRST, true],
    [REST, true],
  ]);
  await page.waitForTimeout(800); // the stand-in engine takes 0.6 s over its first piece
  expect(await clipsPlayed(page)).toBe(0); // made, not played

  await readTheExample(page);
  await expect.poll(() => clipsPlayed(page)).toBe(2);
  await expect(page.getByRole("status")).toBeHidden();
  expect(await asked(page)).toHaveLength(3); // nothing was made a second time

  // The same goes for the screen the app opens on.
  await page.reload();
  await expect.poll(() => asked(page).then((all) => all.map((request) => request.text ?? "load the voice"))).toEqual(["load the voice", FIRST, REST]);
});

test("where Kokoro has never run, nothing is loaded or made until a tap", async ({ page }) => {
  await listen(page);
  const engine = await standInForEngine(page, ENGINE);
  await chooseKokoro(page);
  await bringInTheMaterial(page);
  await page.reload();
  await openTheMaterial(page);
  await page.waitForTimeout(500);
  expect([engine.starts, await asked(page)]).toEqual([0, []]);

  await readTheExample(page);
  await expect.poll(() => clipsPlayed(page)).toBe(2);
  expect(engine.starts).toBe(1);
});

test("of a screen with many lines only the first eight are made ahead, and a line further down is made when it is tapped", async ({ page }) => {
  await listen(page);
  await standInForEngine(page, ENGINE);
  await chooseKokoro(page);
  await listenButton(page).click();
  await expect.poll(() => clipsPlayed(page)).toBe(1);
  await bringInTheMaterial(page, BACKUP_WITH_TWELVE_LINES);

  await page.reload();
  await openTheMaterial(page);
  const madeAhead = () => asked(page).then((all) => all.slice(1).map((request) => request.text));
  await expect.poll(madeAhead).toEqual(TWELVE.slice(0, 8));
  await page.waitForTimeout(500);
  expect(await madeAhead()).toEqual(TWELVE.slice(0, 8));

  await page.locator("p.speakable", { hasText: TWELVE[11] }).getByRole("button", { name: "朗读" }).click();
  await expect.poll(() => clipsPlayed(page)).toBe(1);
  expect((await asked(page)).at(-1)).toEqual({ id: 10, text: TWELVE[11], voice: "af_heart", speed: 0.9 });
});

// A visit in which Kokoro has run before and the material's lines are being made ahead, without end.
async function leaveLinesBeingMade(page) {
  await standInForEngine(page, ENGINE);
  await chooseKokoro(page);
  await listenButton(page).click();
  await expect.poll(() => clipsPlayed(page)).toBe(1);
  await bringInTheMaterial(page);
  await standInForEngine(page, ENGINE_STUCK_ON_A_LINE);
  await page.reload();
  await openTheMaterial(page);
  await expect.poll(() => remembered(page, "kokoro-working")).toBe("1");
}

// The app goes out of view, or comes back, as when another app is opened over it.
const outOfView = (page, away) =>
  page.evaluate((hidden) => {
    if (hidden) Object.defineProperty(document, "hidden", { value: true, configurable: true });
    else delete document.hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  }, away);

test("a page that died while making lines ahead is left alone at the next start, and a tap puts that right", async ({ page, context }) => {
  await listen(page);
  await leaveLinesBeingMade(page);
  await page.goto("chrome://crash").catch(() => {});

  const next = await context.newPage();
  await listen(next);
  const engine = await standInForEngine(next, ENGINE);
  await next.goto(`${APP}/#/`);
  await openTheMaterial(next);
  await next.waitForTimeout(500);
  expect([engine.starts, await asked(next)]).toEqual([0, []]);
  // Putting the app away and coming back does not lift that; only a tap that works does.
  await outOfView(next, true);
  await outOfView(next, false);
  expect(await remembered(next, "kokoro-working")).toBe("1");

  await readTheExample(next);
  await expect.poll(() => clipsPlayed(next)).toBe(2);
  expect(await remembered(next, "kokoro-working")).toBeNull();
  await next.reload();
  await expect.poll(() => asked(next).then((all) => all[0])).toEqual({ id: 1, warm: true, quiet: true });
});

test("work under way is noted only while the app is in view, so an app put away or closed is not taken for one that died", async ({ page }) => {
  await listen(page);
  await leaveLinesBeingMade(page);

  await outOfView(page, true);
  expect(await remembered(page, "kokoro-working")).toBeNull();
  await outOfView(page, false);
  expect(await remembered(page, "kokoro-working")).toBe("1");

  // Closed in the ordinary way while the work is under way: the next start loads the voice as usual.
  await page.reload();
  await expect.poll(() => asked(page).then((all) => all[0])).toEqual({ id: 1, warm: true, quiet: true });
});

test("the downloaded voice model can be removed from the device, after which nothing is loaded until a tap", async ({ page }) => {
  await listen(page);
  await standInForEngine(page, ENGINE);
  await chooseKokoro(page);
  const remove = page.getByRole("button", { name: "删除声音模型" });
  await remove.click();
  await expect(page.getByRole("status")).toHaveText("这台设备上还没有下载声音模型。");

  await listenButton(page).click();
  await expect.poll(() => clipsPlayed(page)).toBe(1);
  // What the real engine leaves on the device once it has run, next to caches that are not its own.
  await page.evaluate(async () => {
    for (const name of ["transformers-cache", "kokoro-voices", "shell-test", "whisper-model"]) await (await caches.open(name)).put("/kept", new Response("x"));
  });
  await remove.click();
  await expect(page.getByRole("status")).toHaveText("声音模型已删除，下次用 Kokoro 朗读时会重新下载。");
  expect(await page.evaluate(() => caches.keys())).toEqual(["shell-test", "whisper-model"]);

  await page.reload();
  await page.waitForTimeout(500);
  expect(await asked(page)).toEqual([]);
  await listenButton(page).click();
  await expect.poll(() => clipsPlayed(page)).toBe(1);
});

test("when the voice model is no longer on the device, opening the app says nothing and waits for a tap", async ({ page }) => {
  await listen(page);
  await standInForEngine(page, ENGINE);
  await chooseKokoro(page);
  await listenButton(page).click();
  await expect.poll(() => clipsPlayed(page)).toBe(1);
  expect(await remembered(page, "kokoro-ready")).toBe("1");

  await standInForEngine(page, ENGINE_WITHOUT_ITS_MODEL);
  await page.reload();
  await expect.poll(() => remembered(page, "kokoro-ready")).toBeNull();
  await expect(page.getByRole("status")).toBeHidden();
  await page.reload();
  await page.waitForTimeout(500);
  expect(await asked(page)).toEqual([]);
});

// ---------- Azure ----------
test("with Azure chosen a line is read in the chosen cloud voice, and reading it again fetches nothing", async ({ page }) => {
  const errors = watchConsole(page);
  await listen(page);
  const sent = await standInForAzure(page);
  await page.goto(`${APP}/#/settings`);

  await page.getByLabel("朗读方式").selectOption({ label: "Azure（云端）" });
  await expect(page.getByLabel("系统声音")).toBeHidden();
  await fillIn(page, "Azure 语音密钥", "test-azure-key");
  await fillIn(page, "Azure 区域", "Australia East");
  await expect(page.getByLabel("Azure 区域")).toHaveValue("australiaeast");
  await page.getByLabel("Azure 声音").selectOption({ label: "Andrew（美音，男）" });
  await shot(page, "15-azure-settings");

  await listenButton(page).click();
  await expect.poll(() => clipsPlayed(page)).toBe(1);
  expect(sent).toHaveLength(1);
  expect(sent[0].headers["ocp-apim-subscription-key"]).toBe("test-azure-key");
  expect(sent[0].headers["content-type"]).toBe("application/ssml+xml");
  expect(sent[0].headers["x-microsoft-outputformat"]).toBe("audio-24khz-48kbitrate-mono-mp3");
  expect(sent[0].body).toContain(`<voice name="en-US-AndrewNeural"><prosody rate="0.9">${LINE}</prosody>`);

  await listenButton(page).click();
  await expect.poll(() => clipsPlayed(page)).toBe(2);
  expect(sent).toHaveLength(1);
  const all = await heard(page);
  expect(all.played[0].length).toBeCloseTo(0.1);
  expect([all.spoken, all.asked]).toEqual([[], []]); // neither the built-in voice nor Kokoro was involved

  // Key, region and voice are kept on this device.
  await page.reload();
  await expect(page.getByLabel("Azure 语音密钥")).toHaveValue("test-azure-key");
  await expect(page.getByLabel("Azure 声音")).toHaveValue("en-US-AndrewNeural");
  expect(errors).toEqual([]);
});

test("a missing Azure key or region and a rejected key are each explained, and nothing is played", async ({ page }) => {
  await listen(page);
  const sent = await standInForAzure(page, 401);
  await page.goto(`${APP}/#/settings`);
  await page.getByLabel("朗读方式").selectOption({ label: "Azure（云端）" });

  await listenButton(page).click();
  await expect(page.getByRole("status")).toHaveText("先填 Azure 语音密钥。");
  await fillIn(page, "Azure 语音密钥", "wrong-key");
  await listenButton(page).click();
  await expect(page.getByRole("status")).toHaveText("先填 Azure 区域，例如 australiaeast。");
  expect(sent).toHaveLength(0);

  await fillIn(page, "Azure 区域", "australiaeast");
  await listenButton(page).click();
  await expect(page.getByRole("status")).toHaveText("Azure 语音密钥无效，或和区域对不上。");
  expect(sent).toHaveLength(1);
  const all = await heard(page);
  expect([all.played, all.spoken]).toEqual([[], []]);
  await expect(listenButton(page)).toBeEnabled();
});
