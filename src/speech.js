// Reads English text aloud with the browser's built-in voices.
export function englishVoices() {
  if (!("speechSynthesis" in window)) return [];
  return window.speechSynthesis.getVoices().filter((v) => /^en[-_]/i.test(v.lang));
}

export function speak(text, { voice, rate }) {
  if (!("speechSynthesis" in window)) throw new Error("这个浏览器不支持朗读。");
  const synth = window.speechSynthesis;
  synth.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  const chosen = englishVoices().find((v) => v.voiceURI === voice);
  utterance.lang = chosen ? chosen.lang : "en-US";
  if (chosen) utterance.voice = chosen;
  utterance.rate = rate;
  synth.speak(utterance);
}
