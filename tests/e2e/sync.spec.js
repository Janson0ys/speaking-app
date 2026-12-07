// Two devices sharing their data through the user's GitHub repository.
// GitHub is stood in for (see fakeGitHub), so these tests guard what the app does with the shared
// file: what it writes, how it merges, what it shows. They do not prove the real GitHub accepts it.
import { expect, test } from "@playwright/test";
import { ANSWER, APP, CLAUDE, EXPRESSIONS, FEEDBACK, QUESTIONS, TRANSCRIPT, fakeGitHub, shot, standIn, watchConsole } from "./helpers.js";

test.use({ serviceWorkers: "block" });

// What a second device would have saved: one material, not yet practised.
const FROM_THE_OTHER_DEVICE = JSON.stringify({
  app: "speaking-app",
  version: 1,
  materials: [
    {
      id: "other-material",
      title: "电脑上加的素材",
      text: "A transcript added on the other device.",
      createdAt: "2026-12-01T00:00:00.000Z",
      expressions: [{ id: "other-expression", phrase: "lock in", meaning_zh: "全神贯注", usage_zh: "说专心做一件事。", example: "I was locked in all morning.", everyday: true, card: null }],
    },
  ],
});

async function connect(page, token = "good-token") {
  await page.goto(`${APP}/#/settings`);
  await page.getByLabel("仓库").fill("someone/speaking-app-data");
  await page.getByLabel("同步令牌").fill(token);
  await page.getByLabel("同步令牌").blur();
  await page.getByRole("button", { name: "立即同步" }).click();
}

async function addCookingMaterial(page) {
  await standIn(page, CLAUDE, [{ expressions: EXPRESSIONS }, { questions: QUESTIONS }, FEEDBACK]);
  await page.goto(`${APP}/#/settings`);
  await page.getByLabel("Claude 密钥").fill("test-claude-key");
  await page.getByLabel("Claude 密钥").blur();
  await page.goto(`${APP}/#/new`);
  await page.getByLabel("标题").fill("学做饭的故事");
  await page.getByLabel("字幕").fill(TRANSCRIPT);
  await page.getByRole("button", { name: "提取表达" }).click();
  await expect(page.getByRole("heading", { name: "学做饭的故事" })).toBeVisible();
}

test("a material added on one device and practised on another ends up, with its progress, on both", async ({ page, browser }) => {
  const errors = watchConsole(page);
  const github = fakeGitHub();
  await github.attach(page.context());

  // Phone: connect while still empty, then add a material.
  await connect(page);
  await expect(page.getByRole("status")).toHaveText("同步完成。");
  expect(github.file).toBeNull();
  await shot(page, "11-sync-settings");
  await addCookingMaterial(page);
  await expect.poll(() => github.writes).toBe(1);
  expect(github.file.text).toContain("学做饭的故事");
  expect(github.file.text).not.toContain("test-claude-key");
  expect(github.file.text).not.toContain("good-token");

  // Computer: a second, empty browser connects to the same repository and finds the material.
  const context = await browser.newContext({ serviceWorkers: "block" });
  await github.attach(context);
  const computer = await context.newPage();
  const computerErrors = watchConsole(computer);
  await standIn(computer, CLAUDE, [{ questions: QUESTIONS }, FEEDBACK]);
  await connect(computer);
  await expect(computer.getByRole("status")).toHaveText("同步完成。");
  await computer.getByLabel("Claude 密钥").fill("test-claude-key");
  await computer.getByLabel("Claude 密钥").blur();
  await computer.getByRole("link", { name: "素材" }).click();
  await computer.getByRole("link", { name: "学做饭的故事" }).click();
  expect(github.writes).toBe(1); // it had nothing new, so it saved nothing

  // Computer: practise three expressions there.
  await computer.getByRole("button", { name: "练习选中的 3 个" }).click();
  await computer.getByRole("button", { name: "出题" }).click();
  await computer.getByRole("button", { name: QUESTIONS[0] }).click();
  await computer.getByLabel("你的回答").fill(ANSWER);
  await computer.getByRole("button", { name: "提交回答" }).click();
  await computer.getByRole("button", { name: "完成这一题" }).click();
  await expect.poll(() => github.writes).toBe(2);

  // Phone, three days later, when all three are due: it never practised, yet just opening the app brings the progress over.
  await page.clock.setFixedTime(Date.now() + 3 * 86400000);
  await page.goto(`${APP}/#/`);
  await page.reload();
  await expect(page.getByText("今天有 3 个表达要复习")).toBeVisible();
  await shot(page, "12-synced-home");
  expect(github.writes).toBe(2);
  // Before the first save the file does not exist, and the browser logs that 404; nothing else may be logged.
  expect(errors.filter((line) => !line.includes("404 (Not Found)"))).toEqual([]);
  expect(computerErrors).toEqual([]);
  await context.close();
});

test("a rejected token is reported in settings and on the home screen, and nothing on the device is lost", async ({ page }) => {
  const github = fakeGitHub();
  await github.attach(page.context());
  await addCookingMaterial(page);

  await connect(page, "wrong-token");
  await expect(page.getByRole("status")).toHaveText("同步令牌无效或已过期，请到“设置”里换一个。");
  await expect(page.locator("#sync-status")).toHaveText("同步令牌无效或已过期，请到“设置”里换一个。");
  await page.getByRole("link", { name: "素材" }).click();
  await expect(page.getByText("同步没成功：同步令牌无效或已过期，请到“设置”里换一个。")).toBeVisible();
  await expect(page.getByRole("link", { name: "学做饭的故事" })).toBeVisible();
  expect(github.file).toBeNull();
  await shot(page, "13-sync-failed");
});

test("when the other device saves first, this one merges that in and saves again", async ({ page }) => {
  const github = fakeGitHub();
  await github.attach(page.context());
  await connect(page);
  await expect(page.getByRole("status")).toHaveText("同步完成。");

  github.beforeNextWrite = () => github.put(FROM_THE_OTHER_DEVICE);
  await addCookingMaterial(page);
  await expect.poll(() => github.writes).toBe(1);
  expect(github.file.text).toContain("学做饭的故事");
  expect(github.file.text).toContain("电脑上加的素材");
  await page.getByRole("link", { name: "素材" }).click();
  await expect(page.getByRole("link", { name: "电脑上加的素材" })).toBeVisible();
  await expect(page.getByRole("link", { name: "学做饭的故事" })).toBeVisible();
});

test("a shared file too large to arrive in one piece is still read", async ({ page }) => {
  const github = fakeGitHub();
  github.put(FROM_THE_OTHER_DEVICE);
  github.large = true;
  await github.attach(page.context());

  await connect(page);
  await expect(page.getByRole("status")).toHaveText("同步完成。");
  await page.getByRole("link", { name: "素材" }).click();
  await expect(page.getByRole("link", { name: "电脑上加的素材" })).toBeVisible();
  expect(github.writes).toBe(0);
});

test("a data.json that is not ours is left untouched", async ({ page }) => {
  const github = fakeGitHub();
  github.put("someone else's notes");
  await github.attach(page.context());
  await addCookingMaterial(page);

  await connect(page);
  await expect(page.getByRole("status")).toHaveText("仓库里的 data.json 不是本软件的数据，没有改动它。");
  expect(github.file.text).toBe("someone else's notes");
  expect(github.writes).toBe(0);
});

test("a material deleted on one device goes from the shared file and from the other device, and one filed in a folder is filed there too", async ({ page, browser }) => {
  const github = fakeGitHub();
  const both = JSON.parse(FROM_THE_OTHER_DEVICE);
  both.materials.push({ ...both.materials[0], id: "doomed", title: "要删掉的素材", expressions: [{ ...both.materials[0].expressions[0], id: "doomed-expression" }] });
  github.put(JSON.stringify(both));
  await github.attach(page.context());
  await connect(page);
  await expect(page.getByRole("status")).toHaveText("同步完成。");
  const context = await browser.newContext({ serviceWorkers: "block" });
  await github.attach(context);
  const computer = await context.newPage();
  await connect(computer);
  await expect(computer.getByRole("status")).toHaveText("同步完成。");
  expect(github.writes).toBe(0);

  // Phone: file one material, delete the other.
  const manage = async (title) => {
    await page.getByRole("link", { name: "素材", exact: true }).click();
    await page.getByRole("link", { name: title }).click();
    await page.locator("summary", { hasText: "管理" }).click();
  };
  await manage("电脑上加的素材");
  await page.getByLabel("文件夹", { exact: true }).selectOption({ label: "新建文件夹…" });
  await page.getByLabel("新文件夹的名字").fill("YouTube");
  await page.getByLabel("新文件夹的名字").press("Enter");
  await expect.poll(() => github.writes).toBe(1);
  await manage("要删掉的素材");
  await page.getByRole("button", { name: "删除这份素材" }).click();
  await page.getByRole("button", { name: "再点一次确认删除" }).click();
  await expect.poll(() => github.writes).toBe(2);
  const saved = JSON.parse(github.file.text);
  expect(saved.materials.map((m) => [m.title, m.folder])).toEqual([["电脑上加的素材", "YouTube"]]);
  expect(saved.removed).toEqual(["doomed"]);

  // Computer: just opening the app brings both changes over, and it has nothing to save.
  await computer.goto(`${APP}/#/`);
  await computer.reload();
  await expect(computer.getByRole("heading", { name: "YouTube" })).toBeVisible();
  await expect(computer.getByRole("link", { name: "电脑上加的素材" })).toBeVisible();
  await expect(computer.getByRole("link", { name: "要删掉的素材" })).toHaveCount(0);
  expect(github.writes).toBe(2);
  await context.close();
});
