// The whole app state is one plain object. Functions here are pure so they can be tested in Node.
import { gradeFor, isDue, review } from "./schedule.js";

export const PROVIDERS = {
  claude: { label: "Claude", baseURL: "", defaultModel: "claude-opus-5-5" },
  deepseek: { label: "DeepSeek", baseURL: "https://api.deepseek.com/anthropic", defaultModel: "deepseek-flash" },
};

// Azure neural voices offered for read-aloud; the names are Azure's own voice ids.
export const AZURE_VOICES = [
  { id: "en-US-AvaNeural", label: "Ava（美音，女）" },
  { id: "en-US-AndrewNeural", label: "Andrew（美音，男）" },
  { id: "en-US-EmmaNeural", label: "Emma（美音，女）" },
  { id: "en-US-BrianNeural", label: "Brian（美音，男）" },
  { id: "en-GB-SoniaNeural", label: "Sonia（英音，女）" },
  { id: "en-GB-RyanNeural", label: "Ryan（英音，男）" },
  { id: "en-AU-NatashaNeural", label: "Natasha（澳音，女）" },
  { id: "en-AU-WilliamNeural", label: "William（澳音，男）" },
];

// Kokoro voices offered for read-aloud, the best-rated of its list first; the ids are Kokoro's own.
export const KOKORO_VOICES = [
  { id: "af_heart", label: "Heart（美音，女）" },
  { id: "af_bella", label: "Bella（美音，女）" },
  { id: "am_michael", label: "Michael（美音，男）" },
  { id: "am_fenrir", label: "Fenrir（美音，男）" },
  { id: "bf_emma", label: "Emma（英音，女）" },
  { id: "bm_george", label: "George（英音，男）" },
];

export function emptyState() {
  return {
    version: 1,
    settings: {
      provider: "claude",
      claude: { key: "", model: PROVIDERS.claude.defaultModel },
      deepseek: { key: "", model: PROVIDERS.deepseek.defaultModel },
      reader: "system", // who reads aloud: "system" (the browser's voice), "kokoro" or "azure"
      voice: "",
      rate: 0.9,
      kokoro: { voice: KOKORO_VOICES[0].id },
      azure: { key: "", region: "", voice: AZURE_VOICES[0].id },
      sync: { repo: "", token: "" },
    },
    materials: [],
    removed: [], // ids of materials the user deleted, kept so that no other copy brings them back
  };
}

const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

export function addMaterial(state, { title, text, expressions, folder = "" }, now = new Date()) {
  const material = {
    id: newId(),
    title: title.trim() || "未命名素材",
    folder,
    text,
    createdAt: now.toISOString(),
    expressions: expressions.map((e) => ({ ...e, id: newId(), card: null })),
  };
  state.materials.unshift(material);
  return material;
}

// The folder a material is filed in, "" for none (as for all materials saved before folders existed).
export const folderOf = (material) => material.folder ?? "";

// The folders in use, in alphabetical order. A folder exists for as long as a material is filed in it.
export function folders(state) {
  return [...new Set(state.materials.map(folderOf))].filter(Boolean).sort((a, b) => a.localeCompare(b, "zh-CN"));
}

export function moveMaterial(state, id, folder, now = new Date()) {
  const material = state.materials.find((m) => m.id === id);
  material.folder = folder;
  material.filedAt = now.toISOString(); // two copies that disagree settle on the later move
}

export function removeMaterial(state, id) {
  state.materials = state.materials.filter((m) => m.id !== id);
  state.removed.push(id);
}

export function allExpressions(state) {
  return state.materials.flatMap((m) => m.expressions.map((e) => ({ ...e, materialId: m.id, materialTitle: m.title })));
}

export function dueExpressions(state, now = new Date()) {
  return allExpressions(state).filter((e) => isDue(e.card, now));
}

export function findExpression(state, id) {
  for (const m of state.materials) {
    const found = m.expressions.find((e) => e.id === id);
    if (found) return found;
  }
  return null;
}

// results: [{ id, used, correct }] from one finished practice question.
export function recordPractice(state, results, now = new Date()) {
  for (const r of results) {
    const expression = findExpression(state, r.id);
    if (expression) expression.card = review(expression.card, gradeFor(r), now);
  }
}

// A backup holds the materials, their review progress and the list of deleted ones, and never the
// API keys or the sync token: it may be pasted anywhere, and it is also what the sync file in the
// user's repository contains.
export function exportBackup(state) {
  return JSON.stringify({ app: "speaking-app", version: state.version, materials: state.materials, removed: state.removed }, null, 2);
}

export function parseBackup(json) {
  let data;
  try {
    data = JSON.parse(json);
  } catch {
    throw new Error("备份内容不是有效的 JSON。");
  }
  if (data?.app !== "speaking-app" || !Array.isArray(data.materials)) {
    throw new Error("这不是本软件导出的备份。");
  }
  return {
    materials: data.materials.filter((m) => m && m.id && Array.isArray(m.expressions)),
    removed: Array.isArray(data.removed) ? data.removed.filter((id) => typeof id === "string") : [], // absent in older backups
  };
}

const reviewedAt = (card) => (card ? new Date(card.last_review ?? 0).getTime() : -1);

const filedAt = (material) => material.filedAt ?? "";

// Folds another copy of the data (a backup, or what another device saved) into this one.
// Materials are combined; for an expression practised in both copies the more recent review wins,
// and for a material filed differently in the two, the more recent move. A material deleted in
// either copy is deleted in both, for good. `ahead` says this copy holds something the other one
// lacks, which is the only case where the other copy needs to be written back.
export function mergeMaterials(state, { materials, removed }) {
  const result = { added: 0, changed: false, ahead: false };
  if (state.removed.some((id) => !removed.includes(id))) result.ahead = true;
  if (removed.some((id) => !state.removed.includes(id))) result.changed = true;
  const gone = new Set([...state.removed, ...removed]);
  state.removed = [...gone];
  state.materials = state.materials.filter((m) => !gone.has(m.id));
  const theirs = materials.filter((m) => !gone.has(m.id));
  if (theirs.length < materials.length) result.ahead = true; // their copy still holds what was deleted here

  const mine = new Map(state.materials.map((m) => [m.id, m]));
  for (const other of theirs) {
    const material = mine.get(other.id);
    if (!material) {
      state.materials.push(other);
      result.added += 1;
      continue;
    }
    if (filedAt(other) > filedAt(material)) {
      material.folder = other.folder;
      material.filedAt = other.filedAt;
      result.changed = true;
    } else if (filedAt(other) < filedAt(material)) {
      result.ahead = true;
    }
    const expressions = new Map(material.expressions.map((e) => [e.id, e]));
    for (const theirExpression of other.expressions) {
      const expression = expressions.get(theirExpression.id);
      if (!expression) {
        material.expressions.push(theirExpression);
        result.changed = true;
      } else if (reviewedAt(theirExpression.card) > reviewedAt(expression.card)) {
        expression.card = theirExpression.card;
        result.changed = true;
      } else if (reviewedAt(theirExpression.card) < reviewedAt(expression.card)) {
        result.ahead = true;
      }
    }
    if (material.expressions.length > other.expressions.length) result.ahead = true;
  }
  if (result.added > 0) {
    result.changed = true;
    state.materials.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))); // newest first, as when adding
  }
  if (state.materials.length > theirs.length) result.ahead = true;
  return result;
}

export function importBackup(state, json) {
  return mergeMaterials(state, parseBackup(json));
}
