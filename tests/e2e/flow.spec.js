// Clicks through the whole practice loop in a real browser at phone size.
// The two model services are stood in for here (no keys exist yet), so these tests guard the app's own
// behaviour: what it sends, what it shows, what it saves. They do not prove the real services answer.
import { expect, test } from "@playwright/test";

const CLAUDE = "https://api.anthropic.com/v1/messages";
const DEEPSEEK = "https://api.deepseek.com/anthropic/v1/messages";
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "POST, OPTIONS" };

const TRANSCRIPT =
  "When I started learning to cook I was completely out of my depth. I would burn things, give up halfway and order " +
  "takeaway. Then a friend told me to stick with one simple recipe until I could make it with my eyes closed. From that " +
  "day on I was locked in. It did not happen overnight, but little by little I got the hang of it, and now cooking is " +
  "second nature to me.";

const EXPRESSIONS = [
  ["out of one's depth", "力不从心", "形容面对超出自己能力的事。", "I felt out of my depth in the first meeting."],
  ["get the hang of", "掌握窍门", "说慢慢学会做某件事。", "You will get the hang of it after a few tries."],
  ["second nature", "习以为常的本能", "形容做得很熟、不用想。", "Driving on the left is second nature to me now."],
  ["stick with", "坚持做", "表示不放弃、继续用同一个办法。", "Stick with the plan for a month."],
].map(([phrase, meaning_zh, usage_zh, example]) => ({ phrase, meaning_zh, usage_zh, example, everyday: true }));

const QUESTIONS = [
  "Tell me about a skill that felt impossible at first.",
  "What is something you now do without thinking?",
  "Describe a time you almost gave up on something.",
  "How do you usually learn a new tool?",
  "What habit took you the longest to build?",
];

const FEEDBACK = {
  overall_zh: "意思表达清楚，用上了两个目标表达。主要问题是时态前后不一致。",
  corrections: [{ original: "I am out of my depth last year", better: "I was out of my depth last year", why_zh: "说过去的事要用过去时。" }],
  better_version: "Last year I was out of my depth with driving, but after a month I got the hang of it.",
  targets: [
    { phrase: "out of one's depth", used: true, correct: true, note_zh: "用得自然。" },
    { phrase: "get the hang of", used: true, correct: false, note_zh: "后面要接 it 或名词。" },
    { phrase: "second nature", used: false, correct: false, note_zh: "可以说 now it is second nature to me。" },
  ],
};

const reply = (object) => ({
  id: "msg_test",
  type: "message",
  role: "assistant",
  model: "test",
  content: [{ type: "text", text: JSON.stringify(object) }],
  stop_reason: "end_turn",
  stop_sequence: null,
  usage: { input_tokens: 1, output_tokens: 1 },
});

// Answers model requests in order and records what the app sent.
async function standIn(page, url, replies) {
  const sent = [];
  await page.route(url, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    sent.push({ url: request.url(), headers: request.headers(), body: request.postDataJSON() });
    const next = replies.shift();
    if (!next) return route.fulfill({ status: 500, headers: CORS, json: { type: "error", error: { type: "api_error", message: "no reply prepared" } } });
    await route.fulfill({ status: next.status ?? 200, headers: CORS, json: next.status ? next.json : reply(next) });
  });
  return sent;
}

function watchConsole(page) {
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
  return errors;
}

// One folder per screen width, so phone and desktop shots sit side by side.
// The window is stretched to the page height first, so the bottom bar is drawn at the bottom of a long page.
async function shot(page, name) {
  const size = page.viewportSize();
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({ width: size.width, height: Math.max(size.height, height) });
  await page.screenshot({ path: `${process.env.SHOT_DIR ?? "screenshots/after"}/${test.info().project.name}/${name}.png` });
  await page.setViewportSize(size);
}

test.use({ serviceWorkers: "block" });

test("add a material, practise three expressions, get feedback, and see them come back for review", async ({ page }) => {
  const errors = watchConsole(page);
  // 9 am in Sydney is still the previous day in UTC, which is what a wrong date would show.
  await page.clock.install({ time: new Date("2026-12-04T09:00:00+11:00") });
  await page.addInitScript(() => {
    window.spoken = [];
    window.speechSynthesis.speak = (utterance) => window.spoken.push({ text: utterance.text, rate: utterance.rate });
  });
  const sent = await standIn(page, CLAUDE, [{ expressions: EXPRESSIONS }, { questions: QUESTIONS }, FEEDBACK]);

  await page.goto("/");
  await expect(page.getByText("还没有素材")).toBeVisible();
  await shot(page, "01-empty");

  await page.getByRole("link", { name: "设置" }).click();
  await page.getByLabel("Claude 密钥").fill("test-claude-key");
  await page.getByLabel("Claude 密钥").blur();
  await shot(page, "02-settings");

  await page.getByRole("link", { name: "素材" }).click();
  await page.getByRole("link", { name: "添加素材" }).click();
  await page.getByLabel("标题").fill("学做饭的故事");
  await page.getByLabel("字幕").fill(TRANSCRIPT);
  await shot(page, "03-new-material");
  await page.getByRole("button", { name: "提取表达" }).click();

  await expect(page.getByRole("heading", { name: "学做饭的故事" })).toBeVisible();
  await expect(page.getByText("get the hang of", { exact: true })).toBeVisible();
  await expect(page.getByText("掌握窍门")).toBeVisible();
  expect(sent[0].url).toBe(CLAUDE);
  expect(sent[0].headers.authorization).toBe("Bearer test-claude-key");
  expect(sent[0].headers["anthropic-beta"]).toContain("server-side-fallback");
  expect(sent[0].body.fallbacks).toBe("default");
  expect(sent[0].body.model).toBe("claude-opus-5-5");
  expect(sent[0].body.output_config.format.type).toBe("json_schema");
  expect(sent[0].body.messages[0].content).toContain(TRANSCRIPT);
  await shot(page, "04-expressions");

  await page.getByRole("button", { name: "朗读" }).first().click();
  const spoken = await page.evaluate(() => window.spoken);
  expect(spoken.map((s) => s.text)).toEqual([EXPRESSIONS[0].example]);
  expect(spoken[0].rate).toBeCloseTo(0.9);

  await page.getByRole("button", { name: "练习选中的 3 个" }).click();
  await page.getByRole("button", { name: "出题" }).click();
  await expect(page.getByRole("button", { name: QUESTIONS[0] })).toBeVisible();
  expect(sent[1].body.messages[0].content).toContain("second nature");
  await shot(page, "05-questions");

  await page.getByRole("button", { name: QUESTIONS[0] }).click();
  await page.getByRole("button", { name: "提交回答" }).click();
  await expect(page.getByRole("status")).toHaveText("回答太短了，多说几句再提交。");
  const answer = "I am out of my depth last year when I learn driving but after a month I get the hang of";
  await page.getByLabel("你的回答").fill(answer);
  await page.getByRole("button", { name: "提交回答" }).click();

  await expect(page.getByRole("heading", { name: "反馈" })).toBeVisible();
  await expect(page.getByText("用了，但不对")).toBeVisible();
  await expect(page.getByText("没用上")).toBeVisible();
  await expect(page.getByText(FEEDBACK.better_version)).toBeVisible();
  expect(sent[2].body.messages[0].content).toContain(answer);
  await shot(page, "06-feedback");

  await page.getByRole("button", { name: "完成这一题" }).click();
  await expect(page.getByText("今天没有到期的表达")).toBeVisible();

  // The next day: the three practised expressions are due, the fourth was never practised.
  await page.clock.setFixedTime(new Date("2026-12-05T09:00:00+11:00"));
  await page.reload();
  await page.getByRole("link", { name: "复习" }).click();
  await expect(page.getByText("3 个表达到期了")).toBeVisible();
  await expect(page.getByText("stick with", { exact: true })).toHaveCount(0);
  await shot(page, "07-review-due");

  await page.getByRole("link", { name: "素材" }).click();
  await expect(page.getByText("今天有 3 个表达要复习")).toBeVisible();
  await shot(page, "08-materials");
  await expect(page.getByText("4 个表达 · 2026/12/4")).toBeVisible();
  expect(errors).toEqual([]);
});

test("switching to DeepSeek sends requests to its address with its own key and model", async ({ page }) => {
  const errors = watchConsole(page);
  const claude = await standIn(page, CLAUDE, []);
  const deepseek = await standIn(page, DEEPSEEK, [{ ok: true }]);

  await page.goto("/#/settings");
  await page.getByLabel("Claude 密钥").fill("test-claude-key");
  await page.getByLabel("当前使用").selectOption("deepseek");
  await page.getByLabel("DeepSeek 密钥").fill("test-deepseek-key");
  await page.getByLabel("DeepSeek 密钥").blur();
  await page.getByRole("button", { name: "测试连接" }).click();

  await expect(page.getByRole("status")).toHaveText("DeepSeek 连接正常。");
  expect(claude).toEqual([]);
  expect(deepseek[0].url).toBe(DEEPSEEK);
  expect(deepseek[0].headers.authorization).toBe("Bearer test-deepseek-key");
  expect(deepseek[0].body.model).toBe("deepseek-flash");
  expect(deepseek[0].body.output_config).toBeUndefined();
  await shot(page, "09-deepseek");

  // The choice and keys survive closing and reopening the app.
  await page.reload();
  await expect(page.getByLabel("当前使用")).toHaveValue("deepseek");
  await expect(page.getByLabel("DeepSeek 密钥")).toHaveValue("test-deepseek-key");
  expect(errors).toEqual([]);
});

test("a missing or rejected key is explained in plain words", async ({ page }) => {
  await standIn(page, CLAUDE, [{ status: 401, json: { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } } }]);
  await page.goto("/#/settings");
  await page.getByRole("button", { name: "测试连接" }).click();
  await expect(page.getByRole("status")).toHaveText("还没有填 Claude 的密钥，请到“设置”里填写。");

  await page.getByLabel("Claude 密钥").fill("wrong-key");
  await page.getByLabel("Claude 密钥").blur();
  await page.getByRole("button", { name: "测试连接" }).click();
  await expect(page.getByRole("status")).toHaveText("密钥无效，请到“设置”里检查。");
  await shot(page, "10-bad-key");
});

test("a backup exported on one phone restores the materials on another, without the keys", async ({ page, browser }) => {
  await standIn(page, CLAUDE, [{ expressions: EXPRESSIONS }]);
  await page.goto("/#/settings");
  await page.getByLabel("Claude 密钥").fill("test-claude-key");
  await page.getByLabel("Claude 密钥").blur();
  await page.goto("/#/new");
  await page.getByLabel("标题").fill("学做饭的故事");
  await page.getByLabel("字幕").fill(TRANSCRIPT);
  await page.getByRole("button", { name: "提取表达" }).click();
  await expect(page.getByText("second nature", { exact: true })).toBeVisible();

  await page.goto("/#/settings");
  await page.getByRole("button", { name: "导出" }).click();
  const backup = await page.locator("#backup").inputValue();
  expect(backup).not.toContain("test-claude-key");

  const other = await (await browser.newContext({ serviceWorkers: "block" })).newPage();
  await other.goto("http://localhost:4173/#/settings");
  await other.locator("#backup").fill(backup);
  await other.getByRole("button", { name: "导入" }).click();
  await expect(other.getByRole("status")).toHaveText("已导入 1 份素材。");
  await other.getByRole("link", { name: "素材" }).click();
  await other.getByRole("link", { name: "学做饭的故事" }).click();
  await expect(other.getByText("second nature", { exact: true })).toBeVisible();
  await expect(other.getByLabel("Claude 密钥")).toHaveCount(0);
});
