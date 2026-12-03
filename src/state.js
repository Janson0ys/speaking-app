// The whole app state is one plain object. Functions here are pure so they can be tested in Node.
import { gradeFor, isDue, review } from "./schedule.js";

export const PROVIDERS = {
  claude: { label: "Claude", baseURL: "", defaultModel: "claude-opus-5-5" },
  deepseek: { label: "DeepSeek", baseURL: "https://api.deepseek.com/anthropic", defaultModel: "deepseek-flash" },
};

export function emptyState() {
  return {
    version: 1,
    settings: {
      provider: "claude",
      claude: { key: "", model: PROVIDERS.claude.defaultModel },
      deepseek: { key: "", model: PROVIDERS.deepseek.defaultModel },
      voice: "",
      rate: 0.9,
    },
    materials: [],
  };
}

const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

export function addMaterial(state, { title, text, expressions }, now = new Date()) {
  const material = {
    id: newId(),
    title: title.trim() || "未命名素材",
    text,
    createdAt: now.toISOString(),
    expressions: expressions.map((e) => ({ ...e, id: newId(), card: null })),
  };
  state.materials.unshift(material);
  return material;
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

// Backups never contain API keys: a backup file may be shared or stored anywhere.
export function exportBackup(state) {
  return JSON.stringify({ app: "speaking-app", version: state.version, materials: state.materials }, null, 2);
}

export function importBackup(state, json) {
  let data;
  try {
    data = JSON.parse(json);
  } catch {
    throw new Error("备份内容不是有效的 JSON。");
  }
  if (data?.app !== "speaking-app" || !Array.isArray(data.materials)) {
    throw new Error("这不是本软件导出的备份。");
  }
  const known = new Set(state.materials.map((m) => m.id));
  const added = data.materials.filter((m) => m && m.id && Array.isArray(m.expressions) && !known.has(m.id));
  state.materials.push(...added);
  return added.length;
}
