// Runs the Kokoro voice model on this device, away from the page so the screen stays responsive.
// The page sends { id, text, voice, speed }; this answers { id, samples, rate }, or { id, failed }
// naming the step that failed ("load" or "speak"). While the model downloads it posts { progress }.
// { id, warm: true } only loads the model, and is answered with { id }. A request marked quiet was
// not started by a tap: it fails rather than download the model when that is not on the device.
import { KokoroTTS, env } from "kokoro-js";

const MODEL = "onnx-community/Kokoro-82M-v1.0-ONNX";
env.wasmPaths = new URL("./ort/", self.location.href).href; // the engine's own files ship with the app

let model = null;
let queue = Promise.resolve(); // one sentence at a time: the engine cannot run two at once

function load() {
  model ??= KokoroTTS.from_pretrained(MODEL, {
    dtype: "q8",
    device: "wasm",
    progress_callback: (step) => {
      if (step.status === "progress" && step.file.endsWith(".onnx")) self.postMessage({ progress: Math.floor(step.progress) });
    },
  }).catch((error) => {
    model = null; // so the next request tries the download again
    throw error;
  });
  return model;
}

// The library keeps the downloaded model in this cache.
async function modelOnDevice() {
  const cache = await caches.open("transformers-cache");
  return (await cache.keys()).some((request) => request.url.endsWith(".onnx"));
}

async function answer({ id, text, voice, speed, warm, quiet }) {
  let step = "load";
  try {
    if (quiet && !model && !(await modelOnDevice())) throw new Error("the voice model is not on this device");
    const tts = await load();
    if (warm) return self.postMessage({ id });
    step = "speak";
    const { audio, sampling_rate: rate } = await tts.generate(text, { voice, speed });
    self.postMessage({ id, samples: audio, rate }, [audio.buffer]);
  } catch (error) {
    console.error(error);
    self.postMessage({ id, failed: step });
  }
}

self.onmessage = ({ data }) => {
  queue = queue.then(() => answer(data));
};
