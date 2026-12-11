import { getReady, listenReady, record, removeWhisper, stopListening, transcribe } from "./listen.js";
import { ask } from "./llm.js";
import { extractTask, feedbackTask, questionsTask } from "./prompts.js";
import { englishVoices, prepare, regionId, removeKokoro, speak, warmUp } from "./speech.js";
import {
  AZURE_VOICES,
  KOKORO_VOICES,
  PROVIDERS,
  addMaterial,
  dueExpressions,
  exportBackup,
  findExpression,
  folderOf,
  folders,
  importBackup,
  moveMaterial,
  recordPractice,
  removeMaterial,
} from "./state.js";
import { loadState, saveState } from "./store.js";
import { SyncError, syncMaterials } from "./sync.js";

const MAX_TARGETS = 10;
const NEW_FOLDER = " new"; // the value of the "new folder" choice; no folder has it, as names are trimmed
const view = document.getElementById("view");
let state;
let practice = null; // { targets: [expression], questions, question, answer, feedback }
let syncing = null; // the sync run in flight, if any
let syncAgain = false; // something changed while it was running
let lastSync = { at: null, error: "" };
let onScreen = []; // the lines of the screen being built that have a read-aloud button

// ---------- small DOM helpers (all model text goes in as text nodes) ----------
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
    else if (name === "class") node.className = value;
    else if (value === true) node.setAttribute(name, "");
    else if (value !== false && value != null) node.setAttribute(name, value);
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

function show(title, ...children) {
  view.replaceChildren(el("h1", {}, title), ...children.flat().filter(Boolean));
  prepare(onScreen, state.settings);
  onScreen = [];
  window.scrollTo(0, 0);
  const hash = location.hash || "#/";
  const tab = hash.startsWith("#/review") ? "#/review" : hash.startsWith("#/settings") ? "#/settings" : hash === "#/practice" ? "" : "#/";
  for (const link of document.querySelectorAll("nav a")) {
    link.toggleAttribute("aria-current", link.getAttribute("href") === tab);
  }
}

const go = (hash) => {
  if (location.hash === hash) route();
  else location.hash = hash;
};

// The button stays disabled while the audio is being made; what the wait is for shows as a notice.
function speakButton(text, label = "朗读") {
  const button = el("button", { class: "quiet", type: "button", onclick: () => withBusy(button, label, () => speak(text, state.settings, notice)) }, label);
  return button;
}

// A line of English with its read-aloud button at the end of the row.
function speakable(text, kind) {
  onScreen.push(text);
  return el("p", { class: `speakable ${kind}` }, el("span", {}, text), speakButton(text));
}

function notice(message) {
  const box = document.getElementById("notice");
  box.textContent = message;
  box.hidden = !message;
}

// Runs a call to an outside service with the button disabled and errors shown in place.
async function withBusy(button, label, action) {
  const original = button.textContent;
  button.disabled = true;
  button.textContent = label;
  notice("");
  try {
    await action();
  } catch (error) {
    notice(error.message);
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

// ---------- sharing data between devices ----------
function syncLine() {
  if (syncing) return "正在同步…";
  if (lastSync.error) return lastSync.error;
  if (lastSync.at) return `上次同步：${lastSync.at.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`;
  return "";
}

function showSyncLine() {
  const line = document.getElementById("sync-status");
  if (line) line.textContent = syncLine();
}

async function runSync() {
  const errorBefore = lastSync.error;
  let gained = false;
  do {
    syncAgain = false;
    try {
      const { changed } = await syncMaterials(state);
      if (changed) await saveState(state);
      gained ||= changed;
      lastSync = { at: new Date(), error: "" };
    } catch (error) {
      lastSync = { ...lastSync, error: error instanceof SyncError ? error.message : `同步出错：${error?.message ?? error}` };
    }
  } while (syncAgain);
  syncing = null;
  // The home screen lists the materials and reports a failed sync, so it is redrawn when either changed.
  if ((location.hash || "#/") === "#/" && (gained || lastSync.error !== errorBefore)) materialsScreen();
  showSyncLine();
}

// Brings this device and the shared file up to date. Safe to call at any time: runs never
// overlap, and a call made during a run makes it go round once more.
function syncNow() {
  const { repo, token } = state.settings.sync;
  if (!repo || !token) return Promise.resolve();
  if (syncing) syncAgain = true;
  else {
    syncing = runSync();
    showSyncLine();
  }
  return syncing;
}

// ---------- screens ----------
// The choice of a folder for a material: none, one in use, or a new one named on the spot.
function folderField(chosen, onChoose) {
  const option = (value, label = value) => el("option", { value, selected: value === chosen }, label);
  const name = el("input", {
    type: "text",
    "aria-label": "新文件夹的名字",
    placeholder: "新文件夹的名字，比如 YouTube",
    autocomplete: "off",
    hidden: true,
    onchange: () => {
      const folder = name.value.trim();
      if (!folder) return;
      if (![...select.options].some((o) => o.value === folder)) select.insertBefore(option(folder), select.lastChild);
      select.value = folder;
      name.hidden = true;
      name.value = "";
      onChoose(folder);
    },
  });
  const select = el(
    "select",
    {
      id: "folder",
      onchange: () => {
        name.hidden = select.value !== NEW_FOLDER;
        if (name.hidden) onChoose(select.value);
        else name.focus();
      },
    },
    option("", "不放进文件夹"),
    folders(state).map((folder) => option(folder)),
    option(NEW_FOLDER, "新建文件夹…"),
  );
  return [el("label", { for: "folder" }, "文件夹"), select, name];
}

function materialsScreen() {
  const due = dueExpressions(state).length;
  const listOf = (folder) =>
    el(
      "ul",
      { class: "list" },
      state.materials
        .filter((m) => folderOf(m) === folder)
        .map((m) =>
          el(
            "li",
            {},
            el("a", { href: `#/m/${m.id}` }, m.title),
            el("span", { class: "muted" }, `${m.expressions.length} 个表达 · ${new Date(m.createdAt).toLocaleDateString("zh-CN")}`),
          ),
        ),
    );
  show(
    "素材",
    due > 0 && el("p", {}, el("a", { href: "#/review" }, `今天有 ${due} 个表达要复习`)),
    lastSync.error && el("p", { class: "muted" }, `同步没成功：${lastSync.error}`),
    el("p", {}, el("a", { class: "button primary", href: "#/new" }, "添加素材")),
    state.materials.length === 0 && el("p", { class: "muted" }, "还没有素材。粘贴一段你想看的英文视频字幕开始。"),
    listOf(""),
    folders(state).flatMap((folder) => [el("h2", { class: "folder" }, folder), listOf(folder)]),
  );
}

function newMaterialScreen() {
  const title = el("input", { id: "title", type: "text", placeholder: "比如视频标题", autocomplete: "off" });
  const text = el("textarea", { id: "transcript", rows: 10, placeholder: "把字幕文本粘贴到这里" });
  let folder = "";
  const submit = el(
    "button",
    {
      class: "primary",
      type: "button",
      onclick: () =>
        withBusy(submit, "正在提取，约需半分钟…", async () => {
          const transcript = text.value.trim();
          if (transcript.length < 200) throw new Error("字幕太短了，至少粘贴一两分钟的内容。");
          const result = await ask(state.settings, extractTask(transcript));
          if (!Array.isArray(result.expressions) || result.expressions.length === 0) {
            throw new Error("没有提取到表达，请换一段素材再试。");
          }
          const material = addMaterial(state, { title: title.value, text: transcript, expressions: result.expressions, folder });
          await saveState(state);
          syncNow();
          go(`#/m/${material.id}`);
        }),
    },
    "提取表达",
  );
  show(
    "添加素材",
    el("label", { for: "title" }, "标题"),
    title,
    folderField("", (chosen) => (folder = chosen)),
    el("label", { for: "transcript" }, "字幕"),
    text,
    el("p", { class: "actions" }, submit),
  );
}

function expressionItem(e, picked, onToggle) {
  return el(
    "li",
    { class: "expression" },
    el(
      "label",
      { class: "pick" },
      el("input", { type: "checkbox", checked: picked.has(e.id), onchange: (ev) => onToggle(e.id, ev.target.checked) }),
      el("strong", {}, e.phrase),
    ),
    el("p", {}, e.meaning_zh),
    el("p", { class: "muted" }, e.usage_zh),
    speakable(e.example, "example"),
  );
}

function pickList(expressions, preselected) {
  const picked = new Set(preselected);
  const start = el("button", { class: "primary", type: "button", onclick: () => startPractice([...picked]) });
  const refresh = () => {
    start.textContent = `练习选中的 ${picked.size} 个`;
    start.disabled = picked.size === 0 || picked.size > MAX_TARGETS;
  };
  const onToggle = (id, on) => {
    if (on) picked.add(id);
    else picked.delete(id);
    refresh();
  };
  refresh();
  return [
    el("ul", { class: "list" }, expressions.map((e) => expressionItem(e, picked, onToggle))),
    el("p", { class: "sticky" }, start),
  ];
}

// Filing a material in a folder and deleting it, folded away until asked for.
function manageBlock(material) {
  let sure = false;
  const remove = el(
    "button",
    {
      class: "quiet",
      type: "button",
      onclick: async () => {
        if (!sure) {
          sure = true;
          remove.textContent = "再点一次确认删除，删除后不能恢复";
          return;
        }
        removeMaterial(state, material.id);
        await saveState(state);
        syncNow();
        go("#/");
      },
    },
    "删除这份素材",
  );
  return el(
    "details",
    { class: "manage" },
    el("summary", {}, "管理"),
    folderField(folderOf(material), async (folder) => {
      moveMaterial(state, material.id, folder);
      await saveState(state);
      syncNow();
      notice(folder ? `已放进“${folder}”。` : "已移出文件夹。");
    }),
    el("p", { class: "actions" }, remove),
  );
}

function materialScreen(id) {
  const material = state.materials.find((m) => m.id === id);
  if (!material) return go("#/");
  const fresh = material.expressions.filter((e) => !e.card).slice(0, 3);
  const preselected = (fresh.length ? fresh : material.expressions.slice(0, 3)).map((e) => e.id);
  show(
    material.title,
    el("p", { class: "muted" }, "先把下面的表达读懂，再去看视频。看完回来挑 3 个开口练。"),
    manageBlock(material),
    pickList(material.expressions, preselected),
  );
}

function reviewScreen() {
  const due = dueExpressions(state);
  if (due.length === 0) {
    return show("复习", el("p", { class: "muted" }, "今天没有到期的表达。练过的表达会按记忆规律排到之后的日子。"));
  }
  show("复习", el("p", { class: "muted" }, `${due.length} 个表达到期了。`), pickList(due, due.slice(0, 3).map((e) => e.id)));
}

function startPractice(ids) {
  const targets = ids.map((id) => findExpression(state, id)).filter(Boolean);
  if (targets.length === 0) return;
  practice = { targets, questions: null, question: "", answer: "", feedback: null };
  go("#/practice");
}

// The button that takes down a spoken answer. The first tap ever fetches the model that does the
// listening. After that a tap starts a recording, and the next one ends it and adds what was said
// to the answer; nothing can be submitted in between. firstTime is the note about that first tap.
function recordButton(answer, submit, firstTime) {
  let recording = null;
  const button = el("button", { class: "record", type: "button", onclick: () => attempt(recording ? finish : begin) }, "录音");
  const showClock = (seconds) => (button.textContent = `停止 ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`);
  // The button at rest, or waiting with the reason written on it.
  const set = (label, waiting) => {
    button.textContent = label;
    button.classList.remove("on");
    button.disabled = submit.disabled = waiting;
  };

  async function attempt(step) {
    notice("");
    try {
      await step();
    } catch (error) {
      recording = null;
      if (!button.isConnected) return; // the user has left this screen
      set("录音", false);
      notice(error.message);
    }
  }

  async function begin() {
    set("正在准备…", true);
    if (!listenReady()) {
      await getReady(notice);
      if (!button.isConnected) return;
      if (firstTime) firstTime.remove();
      set("录音", false);
      return notice("识别模型已下载。点“录音”开始说。");
    }
    const started = await record({ onTick: showClock, onLimit: () => attempt(() => finish("录音满 2 分钟，已自动停止。")) });
    if (!button.isConnected) return started.cancel();
    recording = started;
    button.disabled = false;
    button.classList.add("on");
    showClock(0);
  }

  async function finish(why = "") {
    const done = recording;
    if (!done) return;
    recording = null;
    set("正在识别…", true);
    const said = await transcribe(await done.stop(), notice);
    if (!button.isConnected) return;
    answer.value = [answer.value.trim(), said].filter(Boolean).join(" ");
    practice.answer = answer.value;
    set("录音", false);
    notice(why);
  }

  return button;
}

function practiceScreen() {
  if (!practice) return go("#/");
  const phrases = practice.targets.map((t) => t.phrase);
  const targetList = el("ul", { class: "targets" }, practice.targets.map((t) => el("li", {}, el("strong", {}, t.phrase), " ", t.meaning_zh)));

  if (!practice.question) {
    const load = el(
      "button",
      {
        class: practice.questions ? "quiet" : "primary",
        type: "button",
        onclick: () =>
          withBusy(load, "正在出题…", async () => {
            const result = await ask(state.settings, questionsTask(phrases));
            if (!Array.isArray(result.questions) || result.questions.length === 0) throw new Error("没有出成题，请再试一次。");
            practice.questions = result.questions;
            practiceScreen();
          }),
      },
      practice.questions ? "换一批题" : "出题",
    );
    return show(
      "练习",
      targetList,
      practice.questions &&
        el(
          "ul",
          { class: "list" },
          practice.questions.map((q) =>
            el("li", {}, el("button", { class: "choice", type: "button", onclick: () => ((practice.question = q), practiceScreen()) }, q)),
          ),
        ),
      el("p", { class: "actions" }, load),
    );
  }

  const answer = el("textarea", { id: "answer", rows: 7, placeholder: "点“录音”用英语回答，也可以直接打字" }, practice.answer);
  const submit = el(
    "button",
    {
      class: practice.feedback ? "" : "primary",
      type: "button",
      onclick: () =>
        withBusy(submit, "正在批改…", async () => {
          practice.answer = answer.value.trim();
          if (practice.answer.split(/\s+/).length < 8) throw new Error("回答太短了，多说几句再提交。");
          practice.feedback = await ask(state.settings, feedbackTask({ question: practice.question, phrases, answer: practice.answer }));
          practiceScreen();
        }),
    },
    practice.feedback ? "重新提交" : "提交回答",
  );
  const firstTime = !listenReady() && el("p", { class: "muted note" }, "第一次点“录音”要先下载约 80 MB 的识别模型，请连 Wi-Fi。之后录音在这台设备上识别，不联网也能用。");
  show(
    "练习",
    targetList,
    speakable(practice.question, "question"),
    el("label", { for: "answer" }, "你的回答"),
    answer,
    firstTime,
    el("p", { class: "actions" }, recordButton(answer, submit, firstTime), submit),
    practice.feedback && feedbackBlock(practice.feedback),
  );
}

function feedbackBlock(feedback) {
  const results = practice.targets.map((t) => {
    const found = (feedback.targets ?? []).find((x) => x.phrase?.toLowerCase() === t.phrase.toLowerCase());
    return { id: t.id, phrase: t.phrase, used: Boolean(found?.used), correct: Boolean(found?.correct), note: found?.note_zh ?? "" };
  });
  const verdict = (r) => (r.used ? (r.correct ? "用对了" : "用了，但不对") : "没用上");
  return el(
    "section",
    { id: "feedback" },
    el("h2", {}, "反馈"),
    el("p", {}, feedback.overall_zh),
    el("ul", { class: "list" }, results.map((r) => el("li", {}, el("strong", {}, r.phrase), el("span", { class: "verdict" }, verdict(r)), el("p", { class: "muted" }, r.note)))),
    (feedback.corrections ?? []).length > 0 && el("h2", {}, "要改的地方"),
    el(
      "ul",
      { class: "list" },
      (feedback.corrections ?? []).map((c) => el("li", {}, el("p", { class: "muted" }, el("s", {}, c.original)), el("p", {}, c.better), el("p", { class: "muted" }, c.why_zh))),
    ),
    el("h2", {}, "更好的说法"),
    speakable(feedback.better_version, "example"),
    el(
      "p",
      { class: "actions" },
      el(
        "button",
        {
          class: "primary",
          type: "button",
          onclick: async () => {
            recordPractice(state, results);
            await saveState(state);
            syncNow();
            practice = null;
            go("#/review");
          },
        },
        "完成这一题",
      ),
    ),
  );
}

function settingsScreen() {
  const s = state.settings;
  const save = async () => {
    await saveState(state);
    notice("");
  };
  const providerField = (id) => {
    const key = el("input", { id: `${id}-key`, type: "password", autocomplete: "off", value: s[id].key, placeholder: "只保存在这台设备上", onchange: (e) => ((s[id].key = e.target.value.trim()), save()) });
    const model = el("input", { id: `${id}-model`, type: "text", autocomplete: "off", value: s[id].model, onchange: (e) => ((s[id].model = e.target.value.trim() || PROVIDERS[id].defaultModel), save()) });
    return [el("label", { for: `${id}-key` }, `${PROVIDERS[id].label} 密钥`), key, el("label", { for: `${id}-model` }, `${PROVIDERS[id].label} 模型`), model];
  };
  const test = el(
    "button",
    {
      class: "quiet",
      type: "button",
      onclick: () =>
        withBusy(test, "正在测试…", async () => {
          const result = await ask(s, { system: "Reply with JSON only.", user: 'Reply with {"ok":true}.', shape: '{"ok":true}', schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false } });
          notice(result.ok ? `${PROVIDERS[s.provider].label} 连接正常。` : "连上了，但返回的内容不对。");
        }),
    },
    "测试连接",
  );
  const syncButton = el(
    "button",
    {
      class: "quiet",
      type: "button",
      onclick: () =>
        withBusy(syncButton, "正在同步…", async () => {
          if (!s.sync.repo || !s.sync.token) throw new Error("先填好仓库和同步令牌。");
          await syncNow();
          if (lastSync.error) throw new Error(lastSync.error);
          notice("同步完成。");
        }),
    },
    "立即同步",
  );
  const removeModel = el(
    "button",
    {
      class: "quiet",
      type: "button",
      onclick: () =>
        withBusy(removeModel, "正在删除…", async () => {
          notice((await removeKokoro()) ? "声音模型已删除，下次用 Kokoro 朗读时会重新下载。" : "这台设备上还没有下载声音模型。");
        }),
    },
    "删除声音模型",
  );
  const removeListening = el(
    "button",
    {
      class: "quiet",
      type: "button",
      onclick: () =>
        withBusy(removeListening, "正在删除…", async () => {
          notice((await removeWhisper()) ? "识别模型已删除，下次录音前会重新下载。" : "这台设备上还没有下载识别模型。");
        }),
    },
    "删除识别模型",
  );
  // Each way of reading aloud has its own fields; only those of the chosen one are shown.
  const voiceList = (id, label, chosen, options, onchange) => [
    el("label", { for: id }, label),
    el("select", { id, onchange }, options.map(([value, name]) => el("option", { value, selected: chosen === value }, name))),
  ];
  const readers = {
    system: el(
      "div",
      {},
      voiceList("voice", "系统声音", s.voice, [["", "自动选择"], ...englishVoices().map((v) => [v.voiceURI, `${v.name}（${v.lang}）`])], (e) => ((s.voice = e.target.value), save())),
    ),
    kokoro: el(
      "div",
      {},
      el("p", { class: "muted note" }, "开源的 Kokoro 声音，在这台设备上运行，不用账号。第一次朗读要下载约 100 MB，请连 Wi-Fi；之后不联网也能读。"),
      voiceList("kokoro-voice", "Kokoro 声音", s.kokoro.voice, KOKORO_VOICES.map((v) => [v.id, v.label]), (e) => ((s.kokoro.voice = e.target.value), save())),
      el("p", { class: "actions" }, removeModel),
    ),
    azure: el(
      "div",
      {},
      el("p", { class: "muted note" }, "微软的云端声音，需要 Azure 语音密钥。"),
      el("label", { for: "azure-key" }, "Azure 语音密钥"),
      el("input", { id: "azure-key", type: "password", autocomplete: "off", placeholder: "只保存在这台设备上", value: s.azure.key, onchange: (e) => ((s.azure.key = e.target.value.trim()), save()) }),
      el("label", { for: "azure-region" }, "Azure 区域"),
      el("input", { id: "azure-region", type: "text", autocomplete: "off", autocapitalize: "off", spellcheck: "false", placeholder: "例如 australiaeast", value: s.azure.region, onchange: (e) => ((s.azure.region = e.target.value = regionId(e.target.value)), save()) }),
      voiceList("azure-voice", "Azure 声音", s.azure.voice, AZURE_VOICES.map((v) => [v.id, v.label]), (e) => ((s.azure.voice = e.target.value), save())),
    ),
  };
  const showReader = () => {
    for (const [id, fields] of Object.entries(readers)) fields.hidden = s.reader !== id;
  };
  showReader();
  const backup = el("textarea", { id: "backup", rows: 4, placeholder: "导出的备份会出现在这里；要导入就把备份粘贴进来" });
  show(
    "设置",
    el("h2", {}, "模型"),
    el("label", { for: "provider" }, "当前使用"),
    el(
      "select",
      { id: "provider", onchange: (e) => ((s.provider = e.target.value), save()) },
      Object.entries(PROVIDERS).map(([id, p]) => el("option", { value: id, selected: s.provider === id }, p.label)),
    ),
    providerField("claude"),
    providerField("deepseek"),
    el("p", { class: "actions" }, test),
    el("h2", {}, "朗读"),
    voiceList("reader", "朗读方式", s.reader, [["system", "系统声音"], ["kokoro", "Kokoro（本机运行）"], ["azure", "Azure（云端）"]], (e) => ((s.reader = e.target.value), showReader(), save())),
    Object.values(readers),
    el("label", { for: "rate" }, "语速"),
    el("input", { id: "rate", type: "range", min: "0.6", max: "1.2", step: "0.1", value: String(s.rate), onchange: (e) => ((s.rate = Number(e.target.value)), save()) }),
    el("p", { class: "actions" }, speakButton("This is how fast I will read to you.", "试听")),
    el("h2", {}, "录音"),
    el("p", { class: "muted" }, "练习时的录音由开源的 Whisper 模型在这台设备上转成文字，不用账号，录音不会传到别处。模型约 80 MB，第一次录音前下载。"),
    el("p", { class: "actions" }, removeListening),
    el("h2", {}, "同步"),
    el("p", { class: "muted" }, "素材和复习进度存进你 GitHub 上的一个私有仓库，几台设备共用。密钥不会同步。"),
    el("label", { for: "sync-repo" }, "仓库"),
    el("input", { id: "sync-repo", type: "text", autocomplete: "off", autocapitalize: "off", spellcheck: "false", placeholder: "用户名/仓库名", value: s.sync.repo, onchange: (e) => ((s.sync.repo = e.target.value.trim()), save()) }),
    el("label", { for: "sync-token" }, "同步令牌"),
    el("input", { id: "sync-token", type: "password", autocomplete: "off", placeholder: "只保存在这台设备上", value: s.sync.token, onchange: (e) => ((s.sync.token = e.target.value.trim()), save()) }),
    el("p", { class: "actions" }, syncButton),
    el("p", { id: "sync-status", class: "muted" }, syncLine()),
    el("h2", {}, "备份"),
    el("p", { class: "muted" }, "不开同步时，用它在设备之间手动搬数据。备份里不包含密钥和令牌。"),
    backup,
    el(
      "p",
      { class: "actions" },
      el("button", { class: "quiet", type: "button", onclick: () => ((backup.value = exportBackup(state)), backup.select()) }, "导出"),
      el(
        "button",
        {
          class: "quiet",
          type: "button",
          onclick: async () => {
            try {
              const merged = importBackup(state, backup.value);
              await saveState(state);
              syncNow();
              notice(merged.added > 0 ? `已导入 ${merged.added} 份素材。` : merged.changed ? "素材都已存在，已合并复习进度。" : "备份里没有新的内容。");
            } catch (error) {
              notice(error.message);
            }
          },
        },
        "导入",
      ),
    ),
  );
}

// ---------- routing ----------
function route() {
  notice("");
  stopListening(); // a recording does not outlive its screen
  const hash = location.hash || "#/";
  if (hash.startsWith("#/m/")) return materialScreen(hash.slice(4));
  if (hash === "#/new") return newMaterialScreen();
  if (hash === "#/practice") return practiceScreen();
  if (hash === "#/review") return reviewScreen();
  if (hash === "#/settings") return settingsScreen();
  return materialsScreen();
}

async function start() {
  state = await loadState();
  // Hosted at <user>.github.io, the data repository defaults to that user's speaking-app-data.
  if (!state.settings.sync.repo && location.hostname.endsWith(".github.io")) {
    state.settings.sync.repo = `${location.hostname.split(".")[0]}/speaking-app-data`;
  }
  window.addEventListener("hashchange", route);
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && syncNow());
  if ("speechSynthesis" in window) window.speechSynthesis.onvoiceschanged = () => location.hash === "#/settings" && settingsScreen();
  warmUp(state.settings); // before the first screen, so that its lines are made ahead as well
  route();
  syncNow();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("./sw.js").catch(() => {});
}

start();
