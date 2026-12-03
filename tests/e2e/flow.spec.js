// Clicks through the whole practice loop in a real browser at phone size.
// The two model services are stood in for here (no keys exist yet), so these tests guard the app's own
// behaviour: what it sends, what it shows, what it saves. They do not prove the real services answer.
import { expect, test } from "@playwright/test";

import { ANSWER, APP, CLAUDE, DEEPSEEK, EXPRESSIONS, FEEDBACK, QUESTIONS, TRANSCRIPT, shot, standIn, watchConsole } from "./helpers.js";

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
  await page.getByLabel("你的回答").fill(ANSWER);
  await page.getByRole("button", { name: "提交回答" }).click();

  await expect(page.getByRole("heading", { name: "反馈" })).toBeVisible();
  await expect(page.getByText("用了，但不对")).toBeVisible();
  await expect(page.getByText("没用上")).toBeVisible();
  await expect(page.getByText(FEEDBACK.better_version)).toBeVisible();
  expect(sent[2].body.messages[0].content).toContain(ANSWER);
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
  await other.goto(`${APP}/#/settings`);
  await other.locator("#backup").fill(backup);
  await other.getByRole("button", { name: "导入" }).click();
  await expect(other.getByRole("status")).toHaveText("已导入 1 份素材。");
  await other.getByRole("link", { name: "素材" }).click();
  await other.getByRole("link", { name: "学做饭的故事" }).click();
  await expect(other.getByText("second nature", { exact: true })).toBeVisible();
  await expect(other.getByLabel("Claude 密钥")).toHaveCount(0);
});
