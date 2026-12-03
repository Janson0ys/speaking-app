// Shares the materials and review progress between devices through one file, data.json, in a
// private GitHub repository the user owns. Each run reads the file, folds it into this device's
// data, and writes the combined result back only when this device holds something the file lacks.
import { exportBackup, mergeMaterials, parseBackup } from "./state.js";

const API = "https://api.github.com/repos";
const FILE = "/contents/data.json";

export class SyncError extends Error {}

function toBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function fromBase64(encoded) {
  return new TextDecoder().decode(Uint8Array.from(atob(encoded.replace(/\s/g, "")), (c) => c.charCodeAt(0)));
}

async function call(sync, path, { accept = "application/vnd.github+json", ...init } = {}) {
  let response;
  try {
    response = await fetch(`${API}/${sync.repo}${path}`, {
      ...init,
      cache: "no-store", // a remembered copy of the file would hide what the other device wrote
      headers: { Accept: accept, Authorization: `Bearer ${sync.token}` },
    });
  } catch {
    throw new SyncError("连不上 GitHub，下次打开时会再试。");
  }
  if (response.status === 401) throw new SyncError("同步令牌无效或已过期，请到“设置”里换一个。");
  if (response.status === 403) throw new SyncError("令牌没有这个仓库的读写权限，或请求太频繁。");
  return response;
}

const failed = (response) => new SyncError(`GitHub 报错（${response.status}），稍后会再试。`);

// Returns { sha, text }; both are null while the file has never been written.
async function read(sync) {
  const response = await call(sync, FILE, { accept: "application/vnd.github.object+json" });
  if (response.status === 404) {
    // Either nothing has been saved yet, or the repository itself is out of reach.
    const repository = await call(sync, "");
    if (!repository.ok) throw new SyncError("找不到这个仓库，请检查仓库名，以及令牌是否选中了它。");
    return { sha: null, text: null };
  }
  if (!response.ok) throw failed(response);
  const file = await response.json();
  if (file.encoding === "base64" && file.content) return { sha: file.sha, text: fromBase64(file.content) };
  // A file over 1 MB comes back without its content and has to be asked for raw.
  const raw = await call(sync, FILE, { accept: "application/vnd.github.raw+json" });
  if (!raw.ok) throw failed(raw);
  return { sha: file.sha, text: await raw.text() };
}

// Returns false when the file changed since it was read (another device wrote first).
async function write(sync, text, sha) {
  const body = { message: "Sync from the speaking app", content: toBase64(text), ...(sha ? { sha } : {}) };
  const response = await call(sync, FILE, { method: "PUT", body: JSON.stringify(body) });
  if (response.status === 409 || response.status === 422) return false;
  if (response.status === 404) throw new SyncError("令牌没有这个仓库的写入权限，请检查令牌的 Contents 权限。");
  if (!response.ok) throw failed(response);
  return true;
}

// Brings this device's state and the shared file up to date with each other.
// Returns { changed }: whether this device gained anything.
export async function syncMaterials(state) {
  const sync = state.settings.sync;
  if (!/^[\w.-]+\/[\w.-]+$/.test(sync.repo)) throw new SyncError("仓库要写成“用户名/仓库名”。");
  let changed = false;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const remote = await read(sync);
    let ahead = state.materials.length > 0;
    if (remote.text !== null) {
      let theirs;
      try {
        theirs = parseBackup(remote.text);
      } catch {
        // Never overwrite a file this app cannot read: it may be the only copy of something.
        throw new SyncError("仓库里的 data.json 不是本软件的数据，没有改动它。");
      }
      const merged = mergeMaterials(state, theirs);
      changed ||= merged.changed;
      ahead = merged.ahead;
    }
    if (!ahead || (await write(sync, exportBackup(state), remote.sha))) return { changed };
  }
  throw new SyncError("另一台设备正在同步，稍后会再试。");
}
