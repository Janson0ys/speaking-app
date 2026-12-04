// Reads English text aloud in the way chosen in the settings: the browser's built-in voice, the
// Kokoro model running on this device (src/voice-worker.js), or one of Azure's neural voices.
export class SpeechError extends Error {}

const AZURE_FORMAT = "audio-24khz-48kbitrate-mono-mp3";
const KEPT_CLIPS = 30;
const AHEAD_LINES = 8; // how many of a screen's lines are made before anyone taps them
// Remembered on the device between visits:
const READY = "kokoro-ready"; // Kokoro has run here before, so its model is already downloaded
const WORKING = "kokoro-working"; // work nobody asked for was under way: see noteWork
const MODEL_CACHES = ["transformers-cache", "kokoro-voices"]; // where the Kokoro library keeps its downloads

const clips = new Map(); // audio made this session, finished or under way, so no line is made twice
let context = null;
let playing = [];
let latest = 0;
let engine = null; // the worker running Kokoro
let asked = 0;
const waiting = new Map(); // requests the engine has not answered yet
let reportProgress = () => {};
let ahead = false; // Kokoro may work in the background this session
let upcoming = []; // text still to be made ahead of a tap
let makingAhead = false;
let background = 0; // pieces of work nobody asked for that are under way

const remembered = (key) => {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
};
const remember = (key, on) => {
  try {
    if (on) localStorage.setItem(key, "1");
    else localStorage.removeItem(key);
  } catch {
    // without storage every visit simply starts as a first one
  }
};

// Notes on the device that work nobody asked for is under way while the app is in view. A note
// still there at the next start means the page died in the middle of that work, and the app then
// leaves Kokoro alone until a tap: a device that cannot cope is not made to try at every start.
// An app closed or put away goes out of view first, which removes the note.
const noteWork = () => remember(WORKING, background > 0 && !document.hidden);

async function inBackground(work) {
  background += 1;
  noteWork();
  try {
    return await work();
  } finally {
    background -= 1;
    noteWork();
  }
}

export function englishVoices() {
  if (!("speechSynthesis" in window)) return [];
  return window.speechSynthesis.getVoices().filter((v) => /^en[-_]/i.test(v.lang));
}

// Some browsers carry far better voices than the one they use by default (Edge's "Natural" ones,
// Apple's "Premium" and "Enhanced" ones). Returns the best of those, or null to keep the default.
const quality = (v) => (/natural/i.test(v.name) ? 2 : /premium|enhanced/i.test(`${v.name} ${v.voiceURI}`) ? 1 : 0);
const american = (v) => Number(/^en[-_]US/i.test(v.lang));

export function bestVoice(voices) {
  const better = voices.filter((v) => quality(v) > 0);
  better.sort((a, b) => quality(b) - quality(a) || american(b) - american(a));
  return better[0] ?? null;
}

export function ssmlFor(text, voice, rate) {
  const escaped = text.replace(/[<>&'"]/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<speak version="1.0" xml:lang="en-US"><voice name="${voice}"><prosody rate="${rate}">${escaped}</prosody></voice></speak>`;
}

// "Australia East", as the Azure portal shows it, and "australiaeast" are the same region.
export const regionId = (text) => text.toLowerCase().replace(/\s+/g, "");

// Cuts the text after each boundary, then joins neighbours back together while they fit the limit.
function pieces(text, boundary, limit) {
  const cuts = [...text.matchAll(boundary)].map((match) => match.index + match[0].length);
  const out = [];
  let start = 0;
  let current = "";
  for (const end of [...cuts, text.length]) {
    const part = text.slice(start, end);
    start = end;
    if (current.trim() && (current + part).trim().length > limit) {
      out.push(current.trim());
      current = "";
    }
    current += part;
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

// Kokoro reads about half a minute at most in one go and takes a while per sentence, so a long text
// goes to it a sentence or two at a time: the first sound comes sooner and nothing is cut off.
export function chunks(text) {
  return pieces(text, /[.!?]+["'”’)\]]*\s+/g, 120).flatMap((part) => (part.length > 300 ? pieces(part, /[,;:]\s+/g, 300) : [part]));
}

// The clip with this id, made now unless it already exists or is being made. A failure is not kept.
function kept(id, make) {
  if (!clips.has(id)) {
    if (clips.size >= KEPT_CLIPS) clips.delete(clips.keys().next().value);
    const entry = { clip: make(), done: false };
    clips.set(id, entry);
    entry.clip.then(
      () => (entry.done = true),
      () => clips.get(id) === entry && clips.delete(id),
    );
  }
  return clips.get(id);
}

async function azureClip(text, { azure, rate }) {
  if (!azure.key) throw new SpeechError("先填 Azure 语音密钥。");
  if (!/^[a-z0-9]+$/.test(azure.region)) throw new SpeechError("先填 Azure 区域，例如 australiaeast。");
  return kept(JSON.stringify(["azure", azure.region, azure.voice, rate, text]), async () => {
    let response;
    try {
      response = await fetch(`https://${azure.region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
        method: "POST",
        headers: { "Ocp-Apim-Subscription-Key": azure.key, "Content-Type": "application/ssml+xml", "X-Microsoft-OutputFormat": AZURE_FORMAT },
        body: ssmlFor(text, azure.voice, rate),
      });
    } catch {
      throw new SpeechError("连不上 Azure 语音服务，请检查网络和区域。");
    }
    if (response.status === 401 || response.status === 403) throw new SpeechError("Azure 语音密钥无效，或和区域对不上。");
    if (response.status === 429) throw new SpeechError("Azure 语音请求太频繁，或本月的免费额度已用完。");
    if (!response.ok) throw new SpeechError(`Azure 语音服务出错（${response.status}）。`);
    try {
      return await context.decodeAudioData(await response.arrayBuffer());
    } catch {
      throw new SpeechError("Azure 返回的声音播放不了。");
    }
  }).clip;
}

// Stops the engine and fails whatever it still owed; the next tap starts a fresh one.
function dropEngine(why) {
  for (const { reject } of waiting.values()) reject(new SpeechError(why));
  waiting.clear();
  engine?.terminate();
  engine = null;
  ahead = false;
  upcoming = [];
}

function askEngine(request) {
  if (!engine) {
    engine = new Worker("./voice-worker.js", { type: "module" });
    engine.onmessage = ({ data }) => {
      if ("progress" in data) return reportProgress(data.progress);
      const { resolve, reject } = waiting.get(data.id);
      waiting.delete(data.id);
      if (data.failed === "load") reject(new SpeechError("声音模型没能载入，请连上网络后再试；一直不行就在“设置”里换一种朗读方式。"));
      else if (data.failed) reject(new SpeechError("这句话没能读出来。"));
      else resolve(data);
    };
    // The engine could not start, or stopped.
    engine.onerror = () => dropEngine("这台设备没能把 Kokoro 运行起来，可以在“设置”里换一种朗读方式。");
  }
  asked += 1;
  return new Promise((resolve, reject) => {
    waiting.set(asked, { resolve, reject });
    engine.postMessage({ id: asked, ...request });
  });
}

// The sound of one piece of text in the chosen Kokoro voice, as the engine returns it.
// A quiet request is one no tap started: the engine refuses it rather than download its model.
function kokoroSound(text, { kokoro, rate }, quiet = false) {
  return kept(JSON.stringify(["kokoro", kokoro.voice, rate, text]), async () => {
    const sound = await askEngine({ text, voice: kokoro.voice, speed: rate, ...(quiet && { quiet }) });
    // It works on this device: from now on it may also work ahead of the taps, here and on later visits.
    ahead = true;
    remember(READY, true);
    noteWork(); // a tap that worked lifts the note an earlier visit left behind
    return sound;
  });
}

async function kokoroClip(text, settings, onStatus) {
  const sound = kokoroSound(text, settings);
  if (!sound.done) {
    onStatus("正在准备声音…");
    reportProgress = (percent) => onStatus(percent < 100 ? `正在下载声音模型 ${percent}%，只需下载一次。` : "正在载入声音模型…");
  }
  const { samples, rate } = await sound.clip;
  const clip = context.createBuffer(1, samples.length, rate);
  clip.copyToChannel(samples, 0);
  return clip;
}

// Called once, as the app starts: loads the Kokoro model so the first tap does not have to wait for
// that. Only where Kokoro has run before, and not where the last visit died in the middle of
// background work (see noteWork).
export function warmUp(settings) {
  document.addEventListener("visibilitychange", () => background > 0 && noteWork());
  if (settings.reader !== "kokoro" || !remembered(READY) || remembered(WORKING)) return;
  ahead = true;
  inBackground(() => askEngine({ warm: true, quiet: true })).catch(() => {
    // The model is gone or the engine would not start: wait for a tap before trying again.
    ahead = false;
    remember(READY, false);
  });
}

function makeAhead(settings) {
  makingAhead = true;
  inBackground(async () => {
    while (upcoming.length) await kokoroSound(upcoming.shift(), settings, true).clip;
  })
    .catch(() => (upcoming = [])) // a tap will report what is wrong; nothing is said about work nobody asked for
    .finally(() => (makingAhead = false));
}

// Removes the downloaded Kokoro model from this device and says whether there was one. The next
// reading downloads it again.
export async function removeKokoro() {
  dropEngine("声音模型已删除。");
  remember(READY, false);
  const removed = await Promise.all(MODEL_CACHES.map((name) => caches.delete(name)));
  return removed.includes(true);
}

// Makes the audio for the lines now on screen before anyone taps them, one piece at a time and in
// order, so that a tap plays at once. Whatever an earlier screen still had waiting is dropped.
export function prepare(texts, settings) {
  upcoming = ahead && settings.reader === "kokoro" ? texts.slice(0, AHEAD_LINES).flatMap(chunks) : [];
  if (upcoming.length && !makingAhead) makeAhead(settings);
}

function stop() {
  window.speechSynthesis?.cancel();
  for (const source of playing) source.stop();
  playing = [];
}

// Starts the clip once whatever is already queued has finished; returns when it will end.
function play(clip, after) {
  const source = context.createBufferSource();
  source.buffer = clip;
  source.connect(context.destination);
  const start = Math.max(after, context.currentTime);
  source.start(start);
  playing.push(source);
  return start + clip.duration;
}

function speakBuiltIn(text, { voice, rate }) {
  if (!("speechSynthesis" in window)) throw new SpeechError("这个浏览器不支持朗读。");
  const voices = englishVoices();
  const chosen = voices.find((v) => v.voiceURI === voice) ?? bestVoice(voices);
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = chosen ? chosen.lang : "en-US";
  if (chosen) utterance.voice = chosen;
  utterance.rate = rate;
  window.speechSynthesis.speak(utterance);
}

// Resolves once the reading has started; a long text then carries on piece by piece.
// onStatus is told what the wait is for (a download, say), and "" when the wait is over.
export async function speak(text, settings, onStatus = () => {}) {
  const turn = ++latest;
  stop();
  if (settings.reader === "system") return speakBuiltIn(text, settings);

  // An iPhone only lets a page make sound from inside a tap, so the audio output is opened now,
  // before any audio exists; "playback" keeps it audible with the ringer switched off.
  context ??= new (window.AudioContext ?? window.webkitAudioContext)();
  if (navigator.audioSession) navigator.audioSession.type = "playback";
  context.resume();

  const [parts, clipFor] = settings.reader === "kokoro" ? [chunks(text), kokoroClip] : [[text], azureClip];
  let end = 0;
  const read = async (part, status) => {
    const clip = await clipFor(part, settings, status);
    if (turn !== latest) return false; // something else was tapped while this was being made
    end = play(clip, end);
    return true;
  };
  if (!parts.length || !(await read(parts[0], onStatus))) return;
  onStatus("");
  // The rest follows without holding up the caller; if a later piece fails, the reading ends there.
  (async () => {
    for (const part of parts.slice(1)) if (!(await read(part, () => {}))) return;
  })().catch(() => {});
}
