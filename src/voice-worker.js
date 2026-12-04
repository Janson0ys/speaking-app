// Runs the Kokoro voice model on this device, away from the page so the screen stays responsive.
// The page sends { id, text, voice, speed }; this answers { id, samples, rate }, or { id, failed }
// naming the step that failed ("load" or "speak"). While the model downloads it posts { progress }.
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

async function answer({ id, text, voice, speed }) {
  let step = "load";
  try {
    const tts = await load();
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
