// Shared by the browser tests: sample material, stand-ins for the outside services, screenshots.
import { test } from "@playwright/test";

export const APP = "http://localhost:4173";
export const CLAUDE = "https://api.anthropic.com/v1/messages";
export const DEEPSEEK = "https://api.deepseek.com/anthropic/v1/messages";
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET, POST, PUT, OPTIONS" };

export const TRANSCRIPT =
  "When I started learning to cook I was completely out of my depth. I would burn things, give up halfway and order " +
  "takeaway. Then a friend told me to stick with one simple recipe until I could make it with my eyes closed. From that " +
  "day on I was locked in. It did not happen overnight, but little by little I got the hang of it, and now cooking is " +
  "second nature to me.";

export const EXPRESSIONS = [
  ["out of one's depth", "力不从心", "形容面对超出自己能力的事。", "I felt out of my depth in the first meeting."],
  ["get the hang of", "掌握窍门", "说慢慢学会做某件事。", "You will get the hang of it after a few tries."],
  ["second nature", "习以为常的本能", "形容做得很熟、不用想。", "Driving on the left is second nature to me now."],
  ["stick with", "坚持做", "表示不放弃、继续用同一个办法。", "Stick with the plan for a month."],
].map(([phrase, meaning_zh, usage_zh, example]) => ({ phrase, meaning_zh, usage_zh, example, everyday: true }));

export const QUESTIONS = [
  "Tell me about a skill that felt impossible at first.",
  "What is something you now do without thinking?",
  "Describe a time you almost gave up on something.",
  "How do you usually learn a new tool?",
  "What habit took you the longest to build?",
];

export const ANSWER = "I am out of my depth last year when I learn driving but after a month I get the hang of";

export const FEEDBACK = {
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
export async function standIn(page, url, replies) {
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

// Stands in for the one file the app keeps in the user's GitHub repository, with the rules that
// matter to the app: a token check, 404 until the first save, and a save refused (409) when the
// file changed since it was read. Share one of these between browser contexts to act as two devices.
export function fakeGitHub({ repo = "someone/speaking-app-data", token = "good-token" } = {}) {
  let saves = 0;
  const github = {
    file: null, // { text, sha }
    writes: 0, // saves made by the app
    large: false, // answer as GitHub does for a file over 1 MB
    beforeNextWrite: null, // lets a test slip in "the other device saved first"
    put(text) {
      github.file = { text, sha: `sha-${(saves += 1)}` };
    },
    attach: (context) =>
      context.route("https://api.github.com/**", async (route) => {
        const request = route.request();
        const answer = (status, json) => route.fulfill({ status, headers: CORS, json });
        if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
        const path = new URL(request.url()).pathname;
        const headers = request.headers();
        if (headers.authorization !== `Bearer ${token}`) return answer(401, { message: "Bad credentials" });
        if (path === `/repos/${repo}`) return answer(200, { private: true });
        if (path !== `/repos/${repo}/contents/data.json`) return answer(404, { message: "Not Found" });
        if (request.method() === "GET") {
          if (!github.file) return answer(404, { message: "Not Found" });
          if (headers.accept.includes("raw")) return route.fulfill({ status: 200, headers: CORS, contentType: "text/plain; charset=utf-8", body: github.file.text });
          if (github.large) return answer(200, { sha: github.file.sha, content: "", encoding: "none" });
          const lines = Buffer.from(github.file.text, "utf8").toString("base64").match(/.{1,60}/g).join("\n"); // GitHub wraps the lines
          return answer(200, { sha: github.file.sha, content: lines, encoding: "base64" });
        }
        const body = request.postDataJSON();
        github.beforeNextWrite?.();
        github.beforeNextWrite = null;
        if ((body.sha ?? null) !== (github.file?.sha ?? null)) return answer(409, { message: "data.json does not match" });
        github.put(Buffer.from(body.content, "base64").toString("utf8"));
        github.writes += 1;
        return answer(200, { content: { sha: github.file.sha } });
      }),
  };
  return github;
}

export function watchConsole(page) {
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
  return errors;
}

// One folder per screen width, so phone and desktop shots sit side by side.
// The window is stretched to the page height first, so the bottom bar is drawn at the bottom of a long page.
export async function shot(page, name) {
  const size = page.viewportSize();
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({ width: size.width, height: Math.max(size.height, height) });
  await page.screenshot({ path: `${process.env.SHOT_DIR ?? "screenshots/after"}/${test.info().project.name}/${name}.png` });
  await page.setViewportSize(size);
}
