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
  // The field for a new folder's name shows only while a new folder is being named.
  await expect(page.getByLabel("新文件夹的名字")).toBeHidden();
  await page.getByLabel("文件夹", { exact: true }).selectOption({ label: "新建文件夹…" });
  await page.getByLabel("新文件夹的名字").fill("YouTube");
  await page.getByLabel("字幕").fill(TRANSCRIPT);
  await expect(page.getByLabel("文件夹", { exact: true })).toHaveValue("YouTube");
  await expect(page.getByLabel("新文件夹的名字")).toBeHidden();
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

  // Later the same day nothing has come back, half an hour on or late at night.
  for (const later of ["2026-12-04T09:30:00+11:00", "2026-12-04T23:30:00+11:00"]) {
    await page.clock.setFixedTime(new Date(later));
    await page.reload();
    await expect(page.getByText("今天没有到期的表达")).toBeVisible();
  }

  // The next morning the one that was not used is back; the others follow on the days after.
  await page.clock.setFixedTime(new Date("2026-12-05T07:00:00+11:00"));
  await page.reload();
  await expect(page.getByText("1 个表达到期了")).toBeVisible();
  await expect(page.getByText("second nature", { exact: true })).toBeVisible();

  // Three days on all three practised expressions are due; the fourth was never practised.
  await page.clock.setFixedTime(new Date("2026-12-07T09:00:00+11:00"));
  await page.reload();
  await expect(page.getByText("3 个表达到期了")).toBeVisible();
  await expect(page.getByText("stick with", { exact: true })).toHaveCount(0);
  await shot(page, "07-review-due");

  await page.getByRole("link", { name: "素材", exact: true }).click();
  await expect(page.getByText("今天有 3 个表达要复习")).toBeVisible();
  await expect(page.getByRole("heading", { name: "YouTube" })).toBeVisible(); // the folder chosen when it was added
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

// Three materials as a backup or another device hands them over: one loose, two filed.
const handedOver = (id, title, folder) => ({
  id,
  title,
  ...(folder && { folder }),
  text: "A transcript.",
  createdAt: "2026-12-01T00:00:00.000Z",
  expressions: [{ id: `${id}-e`, phrase: "lock in", meaning_zh: "全神贯注", usage_zh: "说专心做一件事。", example: "I was locked in all morning.", everyday: true, card: null }],
});
const THREE_MATERIALS = JSON.stringify({
  app: "speaking-app",
  version: 1,
  materials: [handedOver("m1", "test"), handedOver("m2", "学做饭的故事", "YouTube"), handedOver("m3", "怎样开口说", "TED")],
});

test("materials are listed under their folders, and one can be moved to a new folder or deleted for good", async ({ page }) => {
  const errors = watchConsole(page);
  const home = () => page.getByRole("link", { name: "素材", exact: true }).click();
  const manage = async (title) => {
    await page.getByRole("link", { name: title }).click();
    await page.locator("summary", { hasText: "管理" }).click();
  };
  const bringIn = async () => {
    await page.getByRole("link", { name: "设置" }).click();
    await page.locator("#backup").fill(THREE_MATERIALS);
    await page.getByRole("button", { name: "导入" }).click();
  };
  await page.goto("/");
  await bringIn();
  await expect(page.getByRole("status")).toHaveText("已导入 3 份素材。");

  // Loose materials come first, then each folder with its own.
  await home();
  await expect(page.locator("main")).toHaveText(/test.*TED.*怎样开口说.*YouTube.*学做饭的故事/s);
  await shot(page, "16-folders");

  await manage("test");
  await expect(page.getByLabel("文件夹", { exact: true })).toHaveValue("");
  await page.getByLabel("文件夹", { exact: true }).selectOption({ label: "新建文件夹…" });
  await page.getByLabel("新文件夹的名字").fill("播客");
  await page.getByLabel("新文件夹的名字").press("Enter");
  await expect(page.getByRole("status")).toHaveText("已放进“播客”。");
  await expect(page.getByLabel("文件夹", { exact: true })).toHaveValue("播客");
  await expect(page.getByLabel("新文件夹的名字")).toBeHidden();
  await shot(page, "17-manage");
  await home();
  await expect(page.locator("main")).toHaveText(/播客.*test.*TED.*怎样开口说.*YouTube.*学做饭的故事/s);

  // Out of the folder again: the folder, now empty, is gone from the list and from the choices.
  await manage("test");
  await page.getByLabel("文件夹", { exact: true }).selectOption({ label: "不放进文件夹" });
  await expect(page.getByRole("status")).toHaveText("已移出文件夹。");
  await home();
  await expect(page.getByRole("heading", { name: "播客" })).toHaveCount(0);

  // Deleting takes two taps, and what is deleted stays gone after a restart.
  await manage("test");
  await expect(page.getByLabel("文件夹", { exact: true }).locator("option")).toHaveText(["不放进文件夹", "TED", "YouTube", "新建文件夹…"]);
  await page.getByRole("button", { name: "删除这份素材" }).click();
  await expect(page.getByRole("heading", { name: "test" })).toBeVisible();
  await page.getByRole("button", { name: "再点一次确认删除，删除后不能恢复" }).click();
  await expect(page.getByRole("heading", { name: "素材" })).toBeVisible();
  await expect(page.getByRole("link", { name: "test" })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("link", { name: "学做饭的故事" })).toBeVisible();
  await expect(page.getByRole("link", { name: "test" })).toHaveCount(0);

  // A backup taken before the deletion does not bring it back.
  await bringIn();
  await expect(page.getByRole("status")).toHaveText("备份里没有新的内容。");
  await home();
  await expect(page.getByRole("link", { name: "test" })).toHaveCount(0);
  expect(errors).toEqual([]);
});
