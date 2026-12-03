// Keeps the state object in IndexedDB on this device.
import { emptyState } from "./state.js";

const DB = "speaking-app";
const STORE = "kv";
const KEY = "state";

function open() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run(mode, action) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = action(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function loadState() {
  const saved = await run("readonly", (store) => store.get(KEY));
  const fresh = emptyState();
  if (!saved) return fresh;
  // Settings added in later versions get their defaults.
  return { ...fresh, ...saved, settings: { ...fresh.settings, ...saved.settings } };
}

export function saveState(state) {
  return run("readwrite", (store) => store.put(JSON.parse(JSON.stringify(state)), KEY));
}
