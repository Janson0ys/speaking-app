// Turns a recording into English text with the Whisper model, on this device and away from the page
// so the screen stays responsive. The page sends { id, samples, rate }, one channel of sound; this
// answers { id, text }, or { id, failed } naming the step that failed ("load" or "hear").
// { id, warm: true } only loads the model, and is answered with { id }. While the model downloads
// it posts { progress }.
import { env, pipeline } from "@huggingface/transformers";
import { resample, stretches } from "./audio.js";

const MODEL = "onnx-community/whisper-base.en";
const PARTS = 2; // the model comes as two large files, fetched side by side
env.backends.onnx.wasm.wasmPaths = new URL("./ort/", self.location.href).href; // the engine's own files ship with the app
env.useCustomCache = true; // a cache of its own (see load), so removing this model leaves the read-aloud voice alone

let model = null;
let queue = Promise.resolve(); // one recording at a time
const fetched = new Map(); // how far each of the model's files has come: [bytes here, bytes in all]

function reportDownload(step) {
  if (step.status !== "progress" || !step.file.endsWith(".onnx")) return;
  fetched.set(step.file, [step.loaded, step.total]);
  if (fetched.size < PARTS) return; // until both sizes are known a percentage would jump about
  const [here, all] = [...fetched.values()].reduce(([a, b], [loaded, total]) => [a + loaded, b + total], [0, 0]);
  self.postMessage({ progress: Math.floor((100 * here) / all) });
}

function load() {
  model ??= (async () => {
    env.customCache ??= await caches.open("whisper-model");
    return pipeline("automatic-speech-recognition", MODEL, { dtype: "q8", device: "wasm", progress_callback: reportDownload });
  })().catch((error) => {
    model = null; // so the next request tries the download again
    throw error;
  });
  return model;
}

async function answer({ id, samples, rate, warm }) {
  let step = "load";
  try {
    const hear = await load();
    if (warm) return self.postMessage({ id });
    step = "hear";
    const heard = [];
    for (const stretch of stretches(resample(samples, rate))) heard.push((await hear(stretch)).text);
    self.postMessage({ id, text: heard.join(" ") });
  } catch (error) {
    console.error(error);
    self.postMessage({ id, failed: step });
  }
}

self.onmessage = ({ data }) => {
  queue = queue.then(() => answer(data));
};
