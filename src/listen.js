// Takes down what is said into the microphone as English text. The sound is taken from the
// microphone as plain numbers (src/record-worklet.js), and the Whisper model that turns it into
// text runs on this device (src/listen-worker.js).
import { audible, tidy } from "./audio.js";
import { remember, remembered } from "./remember.js";

export class ListenError extends Error {}

const LIMIT = 120; // seconds; a recording left running ends here
const READY = "whisper-ready"; // remembered on the device: the model has been loaded here before
const MODEL_CACHE = "whisper-model"; // where the engine keeps the model it downloaded

let engine = null; // the worker running Whisper
let asked = 0;
const waiting = new Map(); // requests the engine has not answered yet
let reportProgress = () => {};
let current = null; // the recording under way

// Stops the engine and fails whatever it still owed; the next recording starts a fresh one.
function dropEngine(why) {
  for (const { reject } of waiting.values()) reject(new ListenError(why));
  waiting.clear();
  engine?.terminate();
  engine = null;
}

function askEngine(request, handedOver = []) {
  if (!engine) {
    engine = new Worker("./listen-worker.js", { type: "module" });
    engine.onmessage = ({ data }) => {
      if ("progress" in data) return reportProgress(data.progress);
      const { resolve, reject } = waiting.get(data.id);
      waiting.delete(data.id);
      if (data.failed === "load") reject(new ListenError("识别模型没能载入，请连上网络后再试。"));
      else if (data.failed) reject(new ListenError("这段录音没能识别出来，请再录一次。"));
      else resolve(data);
    };
    // The engine could not start, or stopped.
    engine.onerror = () => dropEngine("这台设备没能把语音识别运行起来，请改用键盘上的麦克风。");
  }
  asked += 1;
  return new Promise((resolve, reject) => {
    waiting.set(asked, { resolve, reject });
    engine.postMessage({ id: asked, ...request }, handedOver);
  });
}

const explainWait = (onStatus) => (percent) => onStatus(percent < 100 ? `正在下载识别模型 ${percent}%，只需下载一次。` : "正在载入识别模型…");

// Whether the model has been loaded on this device before; if not, a recording has to wait for getReady.
export const listenReady = () => remembered(READY);

// Downloads and loads the model. onStatus is told how far the download has come.
export async function getReady(onStatus) {
  reportProgress = explainWait(onStatus);
  await askEngine({ warm: true });
  remember(READY, true);
}

// Starts recording from the microphone. onTick is told the seconds recorded so far; onLimit is
// called when the recording has run as long as it may. Returns the recording: stop() ends it and
// resolves to its sound, cancel() throws it away.
export async function record({ onTick, onLimit }) {
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) throw new ListenError("这个浏览器不支持录音，请改用键盘上的麦克风。");
  stopListening();
  // Reading aloud sets an iPhone's audio up for playing alone; put back to "auto", the iPhone sets
  // it up for recording by itself, as it does for any page that asks for the microphone.
  if (navigator.audioSession) navigator.audioSession.type = "auto";
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (error) {
    const refused = ["NotAllowedError", "SecurityError"].includes(error?.name);
    throw new ListenError(refused ? "没有麦克风权限。请在系统设置里允许这个应用使用麦克风，再点一次“录音”。" : "没有找到能用的麦克风。");
  }
  // The sound is read off the microphone as it comes. Having the browser save a recording and
  // reading that back in would be less code, but an iPhone cannot always read its own recordings.
  const context = new AudioContext();
  const letGo = () => {
    for (const track of stream.getTracks()) track.stop();
    context.close();
  };
  let tap;
  try {
    await context.audioWorklet.addModule("./record-worklet.js");
    tap = new AudioWorkletNode(context, "take-down", { channelCount: 1, channelCountMode: "explicit" }); // one channel, whatever the microphone has
  } catch {
    letGo();
    throw new ListenError("这台设备没能开始录音，请改用键盘上的麦克风。");
  }
  const blocks = [];
  const handedOver = new Promise((resolve) => {
    tap.port.onmessage = ({ data }) => {
      blocks.push(data.samples);
      if (data.last) resolve();
    };
  });
  context.createMediaStreamSource(stream).connect(tap).connect(context.destination); // the tap passes no sound on; it is connected so that it runs
  context.resume();
  reportProgress = () => {};
  askEngine({ warm: true }).catch(() => {}); // the model loads while the user talks; a failure is reported when the text is asked for

  const started = Date.now();
  const clock = setInterval(() => {
    const seconds = Math.floor((Date.now() - started) / 1000);
    if (seconds >= LIMIT) onLimit();
    else onTick(seconds);
  }, 500);

  const recording = {
    async stop() {
      current = null;
      clearInterval(clock);
      tap.port.postMessage("end");
      await Promise.race([handedOver, new Promise((resolve) => setTimeout(resolve, 500))]); // not kept waiting by audio that has stalled
      letGo();
      const samples = new Float32Array(blocks.reduce((length, block) => length + block.length, 0));
      blocks.reduce((at, block) => (samples.set(block, at), at + block.length), 0);
      if (samples.length < context.sampleRate / 2 || !audible(samples)) throw new ListenError("没有录到声音。离麦克风近一点，再说一次。");
      return { samples, rate: context.sampleRate };
    },
    cancel() {
      current = null;
      clearInterval(clock);
      letGo();
    },
  };
  current = recording;
  return recording;
}

// Throws away the recording under way, if there is one: called when the user leaves the screen.
export function stopListening() {
  current?.cancel();
}

// Turns the sound of a recording into text. onStatus is told what a long wait is for.
export async function transcribe({ samples, rate }, onStatus = () => {}) {
  reportProgress = explainWait(onStatus);
  const { text } = await askEngine({ samples, rate }, [samples.buffer]);
  remember(READY, true);
  const heard = tidy(text);
  if (!heard) throw new ListenError("没有听清，请再说一次。");
  return heard;
}

// Removes the downloaded model from this device and says whether there was one. The next recording
// downloads it again.
export async function removeWhisper() {
  dropEngine("识别模型已删除。");
  remember(READY, false);
  return caches.delete(MODEL_CACHE);
}
