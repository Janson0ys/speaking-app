// Speaking an answer instead of typing it. The microphone is Chrome's stand-in (a beep every
// second) and the Whisper engine is stood in for, so these tests guard the path around them: what
// is taken from the microphone and handed to the engine, what the user is told, where the text ends up. They do not
// prove that the real engine understands speech (tools/check-listen.mjs runs that one), and they
// say nothing about an iPhone.
import { expect, test } from "@playwright/test";
import { APP, CLAUDE, QUESTIONS, shot, standIn, watchConsole } from "./helpers.js";

test.use({ serviceWorkers: "block", permissions: ["microphone"] });

const HEARD = "I was out of my depth at first.";
// Speaks the engine's messages (see src/listen-worker.js): the same sentence for every recording,
// with a note of the kind the model makes of silence. The first request waits for a model download
// that is reported once, part-way.
const ENGINE = `
  let loaded = false;
  self.onmessage = ({ data }) => {
    const reply = () => self.postMessage(data.warm ? { id: data.id } : { id: data.id, text: " ${HEARD} [BLANK_AUDIO]" });
    if (loaded) return reply();
    loaded = true;
    self.postMessage({ progress: 40 });
    setTimeout(reply, 600);
  };
`;
const ENGINE_WITHOUT_ITS_MODEL = `self.onmessage = ({ data }) => self.postMessage({ id: data.id, failed: "load" });`;
const ENGINE_THAT_HEARS_NOTHING = `self.onmessage = ({ data }) => self.postMessage(data.warm ? { id: data.id } : { id: data.id, text: " [BLANK_AUDIO]" });`;

const BACKUP = JSON.stringify({
  app: "speaking-app",
  version: 1,
  materials: [
    {
      id: "m1",
      title: "搬家的故事",
      text: "A transcript.",
      createdAt: "2026-12-01T00:00:00.000Z",
      expressions: [{ id: "e1", phrase: "out of my depth", meaning_zh: "力不从心", usage_zh: "说应付不来。", example: "I was out of my depth when I first moved here.", everyday: true, card: null }],
    },
  ],
});

// Notes what the page asks of the engine (a recording as its rate, length and loudest sample) and
// keeps hold of every microphone it opens.
async function watch(page) {
  await page.addInitScript(() => {
    window.asked = [];
    window.microphones = [];
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, ...rest) {
      const { samples, ...others } = message;
      const loudest = samples?.reduce((most, sample) => Math.max(most, Math.abs(sample)), 0);
      window.asked.push(samples ? { ...others, seconds: samples.length / message.rate, loudest } : message);
      return post.call(this, message, ...rest);
    };
    const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (wanted) => {
      const stream = await open(wanted);
      window.microphones.push(stream);
      return stream;
    };
  });
}

const asked = (page) => page.evaluate(() => window.asked);
const recordingsSent = (page) => asked(page).then((all) => all.filter((request) => "seconds" in request));
const microphonesOpen = (page) => page.evaluate(() => window.microphones.filter((stream) => stream.getTracks().some((track) => track.readyState === "live")).length);

async function standInForEngine(page, script) {
  await page.route("**/listen-worker.js", (route) => route.fulfill({ contentType: "text/javascript", body: script }));
}

// From a fresh device to the box where an answer is given. `downloaded` says whether the model
// that does the listening has been loaded on this device before.
async function reachTheAnswerBox(page, { downloaded = true } = {}) {
  await standIn(page, CLAUDE, [{ questions: QUESTIONS }]);
  await page.goto(`${APP}/#/settings`);
  if (downloaded) await page.evaluate(() => localStorage.setItem("whisper-ready", "1"));
  await page.getByLabel("Claude 密钥").fill("test-claude-key");
  await page.getByLabel("Claude 密钥").blur();
  await page.locator("#backup").fill(BACKUP);
  await page.getByRole("button", { name: "导入" }).click();
  await page.getByRole("link", { name: "素材", exact: true }).click();
  await page.getByRole("link", { name: "搬家的故事" }).click();
  await page.getByRole("button", { name: "练习选中的 1 个" }).click();
  await page.getByRole("button", { name: "出题" }).click();
  await page.getByRole("button", { name: QUESTIONS[0] }).click();
  await expect(page.getByLabel("你的回答")).toBeVisible();
}

const recordButton = (page) => page.locator("button.record");
const submitButton = (page) => page.getByRole("button", { name: "提交回答" });
const FIRST_TIME = "第一次点“录音”要先下载约 80 MB 的识别模型";

test("the first tap fetches the model with the wait explained; after that an answer is recorded, taken down and added to what was typed", async ({ page }) => {
  const errors = watchConsole(page);
  await watch(page);
  await standInForEngine(page, ENGINE);
  await reachTheAnswerBox(page, { downloaded: false });
  await expect(page.getByText(FIRST_TIME)).toBeVisible();
  await shot(page, "18-answer-first-time");

  // First tap: the model, not the microphone.
  await recordButton(page).click();
  await expect(page.getByRole("status")).toHaveText("正在下载识别模型 40%，只需下载一次。");
  await expect(recordButton(page)).toBeDisabled();
  await expect(submitButton(page)).toBeDisabled();
  await expect(page.getByRole("status")).toHaveText("识别模型已下载。点“录音”开始说。");
  await expect(recordButton(page)).toHaveText("录音");
  await expect(page.getByText(FIRST_TIME)).toHaveCount(0); // the note has served its purpose
  expect(await page.evaluate(() => window.microphones.length)).toBe(0);

  // Second tap: a recording, with a running clock, and no submitting while it runs.
  await page.getByLabel("你的回答").fill("Well,");
  await recordButton(page).click();
  await expect(recordButton(page)).toHaveText("停止 0:00");
  await expect(submitButton(page)).toBeDisabled();
  await expect(page.getByRole("status")).toBeHidden();
  await expect(recordButton(page)).toHaveText("停止 0:02", { timeout: 6000 });
  await shot(page, "19-answer-recording");

  await recordButton(page).click();
  await expect(page.getByLabel("你的回答")).toHaveValue(`Well, ${HEARD}`);
  await expect(recordButton(page)).toHaveText("录音");
  await expect(recordButton(page)).toBeEnabled();
  await expect(submitButton(page)).toBeEnabled();
  await expect(page.getByRole("status")).toBeHidden();
  expect(await microphonesOpen(page)).toBe(0); // the microphone was let go of

  // The engine was given the sound that was recorded: about two seconds of it, and not silence.
  const [recording, ...more] = await recordingsSent(page);
  expect(more).toEqual([]);
  expect([44100, 48000]).toContain(recording.rate); // the computer's own rate; the engine brings it down to the model's
  expect(recording.seconds).toBeGreaterThan(1.5);
  expect(recording.seconds).toBeLessThan(4);
  expect(recording.loudest).toBeGreaterThan(0.01);

  // A second recording is added after the first, and from now on the first tap records at once.
  await recordButton(page).click();
  await expect(recordButton(page)).toHaveText("停止 0:01", { timeout: 6000 });
  await recordButton(page).click();
  await expect(page.getByLabel("你的回答")).toHaveValue(`Well, ${HEARD} ${HEARD}`);
  await page.reload(); // the practice is gone with the reload; what the device remembers is not
  expect(await page.evaluate(() => localStorage.getItem("whisper-ready"))).toBe("1");
  expect(errors).toEqual([]);
});

test("with the model already on the device the note about the download is gone and it loads while the user talks", async ({ page }) => {
  await watch(page);
  await standInForEngine(page, ENGINE);
  await reachTheAnswerBox(page);
  await expect(page.getByText(FIRST_TIME)).toHaveCount(0);

  await recordButton(page).click();
  await expect(recordButton(page)).toHaveText(/^停止 0:0\d$/);
  await expect.poll(() => asked(page)).toEqual([{ id: 1, warm: true }]);
  await expect(page.getByRole("status")).toBeHidden(); // nothing is said about loading unless the user is kept waiting
});

test("leaving the screen during a recording lets go of the microphone and takes nothing down", async ({ page }) => {
  await watch(page);
  await standInForEngine(page, ENGINE);
  await reachTheAnswerBox(page);
  await recordButton(page).click();
  await expect(recordButton(page)).toHaveText(/^停止/);
  expect(await microphonesOpen(page)).toBe(1);

  await page.getByRole("link", { name: "设置" }).click();
  await expect.poll(() => microphonesOpen(page)).toBe(0);
  await page.waitForTimeout(500);
  expect(await recordingsSent(page)).toEqual([]);
  await expect(page.getByRole("status")).toBeHidden();
});

test("a recording left running ends by itself at two minutes and is taken down", async ({ page }) => {
  await page.clock.install();
  await watch(page);
  await standInForEngine(page, ENGINE);
  await reachTheAnswerBox(page);
  await recordButton(page).click();
  await expect(recordButton(page)).toHaveText("停止 0:02", { timeout: 6000 }); // long enough for the stand-in microphone to have beeped

  await page.clock.fastForward("01:55");
  await expect(recordButton(page)).toHaveText("停止 1:57");
  await expect(page.getByLabel("你的回答")).toHaveValue("");
  await page.clock.fastForward(4000);
  await expect(page.getByLabel("你的回答")).toHaveValue(HEARD);
  await expect(page.getByRole("status")).toHaveText("录音满 2 分钟，已自动停止。");
  await expect(recordButton(page)).toHaveText("录音");
  expect(await microphonesOpen(page)).toBe(0);
});

test("without leave to use the microphone that is explained and nothing is recorded", async ({ page, context }) => {
  await watch(page);
  await standInForEngine(page, ENGINE);
  await context.clearPermissions();
  await reachTheAnswerBox(page);

  await recordButton(page).click();
  await expect(page.getByRole("status")).toHaveText("没有麦克风权限。请在系统设置里允许这个应用使用麦克风，再点一次“录音”。");
  await expect(recordButton(page)).toHaveText("录音");
  await expect(recordButton(page)).toBeEnabled();
  await expect(submitButton(page)).toBeEnabled();
  expect(await asked(page)).toEqual([]);
});

test("a recording in which nothing can be heard is not given to the model, and the user is told", async ({ page }) => {
  await watch(page);
  await standInForEngine(page, ENGINE);
  // A microphone that picks up nothing at all.
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext();
      await context.resume();
      const [tone, silenced, out] = [context.createOscillator(), context.createGain(), context.createMediaStreamDestination()];
      silenced.gain.value = 0;
      tone.connect(silenced).connect(out);
      tone.start();
      const stream = out.stream;
      window.microphones.push(stream);
      return stream;
    };
  });
  await reachTheAnswerBox(page);

  await recordButton(page).click();
  await expect(recordButton(page)).toHaveText("停止 0:01", { timeout: 6000 });
  await recordButton(page).click();
  await expect(page.getByRole("status")).toHaveText("没有录到声音。离麦克风近一点，再说一次。");
  await expect(page.getByLabel("你的回答")).toHaveValue("");
  await expect(recordButton(page)).toBeEnabled();
  expect(await recordingsSent(page)).toEqual([]);
});

test("when the model makes out no words the answer is left as it was, and the user is told", async ({ page }) => {
  await watch(page);
  await standInForEngine(page, ENGINE_THAT_HEARS_NOTHING);
  await reachTheAnswerBox(page);
  await page.getByLabel("你的回答").fill("Well,");

  await recordButton(page).click();
  await expect(recordButton(page)).toHaveText("停止 0:01", { timeout: 6000 });
  await recordButton(page).click();
  await expect(page.getByRole("status")).toHaveText("没有听清，请再说一次。");
  await expect(page.getByLabel("你的回答")).toHaveValue("Well,");
  await expect(submitButton(page)).toBeEnabled();
});

test("when the model cannot be loaded that is explained, and the button can be tried again", async ({ page }) => {
  await watch(page);
  await standInForEngine(page, ENGINE_WITHOUT_ITS_MODEL);
  await reachTheAnswerBox(page, { downloaded: false });

  await recordButton(page).click();
  await expect(page.getByRole("status")).toHaveText("识别模型没能载入，请连上网络后再试。");
  await expect(recordButton(page)).toHaveText("录音");
  await expect(recordButton(page)).toBeEnabled();
  expect(await page.evaluate(() => window.microphones.length)).toBe(0);
  expect(await page.evaluate(() => localStorage.getItem("whisper-ready"))).toBeNull();
});

test("the downloaded model can be removed from the device without touching the read-aloud voice", async ({ page }) => {
  await page.goto(`${APP}/#/settings`);
  const remove = page.getByRole("button", { name: "删除识别模型" });
  await remove.click();
  await expect(page.getByRole("status")).toHaveText("这台设备上还没有下载识别模型。");

  // What the two engines leave on the device once they have run.
  await page.evaluate(async () => {
    localStorage.setItem("whisper-ready", "1");
    for (const name of ["whisper-model", "transformers-cache", "kokoro-voices"]) await (await caches.open(name)).put("/kept", new Response("x"));
  });
  await shot(page, "20-settings-recording");
  await remove.click();
  await expect(page.getByRole("status")).toHaveText("识别模型已删除，下次录音前会重新下载。");
  expect(await page.evaluate(() => caches.keys())).toEqual(["transformers-cache", "kokoro-voices"]);
  expect(await page.evaluate(() => localStorage.getItem("whisper-ready"))).toBeNull();
});
