// Sound as plain numbers: what a recording goes through between the microphone and the model.
export const RATE = 16000; // samples a second, as the Whisper model takes them
const QUIET = 0.01; // no sample of a recording louder than this: nothing was picked up
const REACH = 8; // how far the smoothing looks to each side, in samples of the new rate
const WINDOW = 30; // seconds of sound the model takes in at once

export const audible = (samples) => samples.some((sample) => Math.abs(sample) > QUIET);

// The same sound at another number of samples a second. On the way down, pitches too high for the
// new rate are smoothed away first; left in, they would come out as lower ones that were never in
// the recording. On the way up (a Bluetooth headset can be slower than the model) there are none.
export function resample(samples, from, to = RATE) {
  if (from === to) return samples;
  const step = from / to; // old samples to one new sample
  const reach = Math.ceil(REACH * Math.max(1, step));
  const weights = new Float32Array(2 * reach + 1);
  for (let k = -reach; k <= reach; k++) {
    const x = (Math.PI * 0.9 * k) / Math.max(1, step); // 0.9: a little below the highest pitch the lower rate can carry
    weights[k + reach] = (k === 0 ? 1 : Math.sin(x) / x) * (0.5 + 0.5 * Math.cos((Math.PI * k) / reach));
  }
  // The smoothed sound at one of the old samples; at either end only the samples that exist count.
  const smooth = (at) => {
    let sum = 0;
    let weight = 0;
    for (let j = Math.max(0, at - reach); j <= Math.min(samples.length - 1, at + reach); j++) {
      sum += samples[j] * weights[j - at + reach];
      weight += weights[j - at + reach];
    }
    return sum / weight;
  };
  const out = new Float32Array(Math.floor(samples.length / step));
  for (let i = 0; i < out.length; i++) {
    const at = Math.floor(i * step);
    const between = i * step - at;
    out[i] = between === 0 ? smooth(at) : (1 - between) * smooth(at) + between * smooth(Math.min(at + 1, samples.length - 1));
  }
  return out;
}

// A long recording in stretches that each fit what the model takes in at once. Each cut is made at
// the quietest moment of the last third of that time, most likely a pause between sentences, so no
// word is cut in two and none is heard twice.
export function stretches(samples, rate = RATE, longest = WINDOW) {
  const pause = Math.round(rate * 0.3); // the length of quiet looked for
  const hop = Math.round(rate * 0.05);
  const out = [];
  let start = 0;
  while (samples.length - start > longest * rate) {
    const end = start + longest * rate;
    let cut = end;
    let quietest = Infinity;
    for (let at = start + Math.floor((longest * rate * 2) / 3); at + pause <= end; at += hop) {
      let loudness = 0;
      for (let i = at; i < at + pause; i++) loudness += samples[i] * samples[i];
      if (loudness < quietest) [quietest, cut] = [loudness, at + Math.floor(pause / 2)];
    }
    out.push(samples.subarray(start, cut));
    start = cut;
  }
  out.push(samples.subarray(start));
  return out;
}

// What the model wrote, without the notes it makes of sounds that are not speech, like "[BLANK_AUDIO]" or "(music)".
export const tidy = (text) => text.replace(/\[[^\]]*\]|\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
