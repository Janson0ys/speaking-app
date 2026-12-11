import assert from "node:assert/strict";
import { test } from "node:test";
import { ModelError, parseJsonLoose } from "../../src/llm.js";
import { createEmptyCard, fsrs, Rating } from "ts-fsrs";
import { gradeFor, isDue, review } from "../../src/schedule.js";
import { audible, resample, stretches, tidy } from "../../src/audio.js";
import { bestVoice, chunks, regionId, ssmlFor } from "../../src/speech.js";
import {
  addMaterial,
  dueExpressions,
  emptyState,
  exportBackup,
  folderOf,
  folders,
  importBackup,
  mergeMaterials,
  moveMaterial,
  parseBackup,
  recordPractice,
  removeMaterial,
} from "../../src/state.js";

const NOW = new Date("2026-12-04T00:00:00Z");
const daysLater = (n) => new Date(NOW.getTime() + n * 86400000);
const sample = (phrase) => ({ phrase, meaning_zh: "意思", usage_zh: "用法", example: "An example.", everyday: true });

test("a model reply wrapped in a code fence or prose still yields the object", () => {
  assert.deepEqual(parseJsonLoose('```json\n{"questions":["a"]}\n```'), { questions: ["a"] });
  assert.deepEqual(parseJsonLoose('Here you go: {"ok":true} Hope it helps.'), { ok: true });
});

test("a reply with no usable JSON is reported as a model error, not a crash", () => {
  assert.throws(() => parseJsonLoose("Sorry, I cannot help."), ModelError);
  assert.throws(() => parseJsonLoose('{"questions":["a"'), ModelError);
});

test("an expression that was not used comes back sooner than one used correctly", () => {
  const missed = review(null, gradeFor({ used: false, correct: false }), NOW);
  const wrong = review(null, gradeFor({ used: true, correct: false }), NOW);
  const right = review(null, gradeFor({ used: true, correct: true }), NOW);
  assert.ok(new Date(missed.due) < new Date(right.due));
  assert.ok(new Date(wrong.due) <= new Date(right.due));
});

test("repeated correct use pushes the next review out by days", () => {
  let card = review(null, gradeFor({ used: true, correct: true }), NOW);
  card = review(card, gradeFor({ used: true, correct: true }), new Date(card.due));
  assert.ok(new Date(card.due) >= daysLater(1));
  assert.equal(isDue(card, NOW), false);
  assert.equal(isDue(card, daysLater(30)), true);
});

// The learner's day runs on the device's clock, so these times are local ones in December 2026.
const at = (day, hour) => new Date(2026, 11, day, hour);
const HOW_IT_WENT = [
  { used: false, correct: false },
  { used: true, correct: false },
  { used: true, correct: true },
];

test("what was practised today does not come back today, however it went", () => {
  for (const result of HOW_IT_WENT) {
    const card = review(null, gradeFor(result), at(4, 9));
    assert.deepEqual([isDue(card, at(4, 9)), isDue(card, at(4, 10)), isDue(card, at(4, 23))], [false, false, false]);
  }
});

test("an expression that was not used comes back the next day, one used wrongly a day later, one used well a day after that", () => {
  const dueOnDay = HOW_IT_WENT.map((result) => {
    const card = review(null, gradeFor(result), at(4, 21));
    return [5, 6, 7, 8].find((day) => isDue(card, at(day, 7))); // looked at in the morning, after an evening's practice
  });
  assert.deepEqual(dueOnDay, [5, 6, 7]);
});

test("a card left by the earlier schedule, due again within minutes, moves on to days at its next review", () => {
  const earlier = fsrs({ enable_fuzz: false }).next(createEmptyCard(at(4, 9)), at(4, 9), Rating.Good).card;
  const stored = { ...earlier, due: earlier.due.toISOString(), last_review: earlier.last_review.toISOString() };
  assert.ok(new Date(stored.due) < at(4, 10));
  const card = review(stored, gradeFor({ used: true, correct: true }), at(4, 10));
  assert.equal(isDue(card, at(4, 23)), false);
  assert.ok(new Date(card.due) >= at(5, 10));
});

test("only practised expressions appear in review, and only once they are due", () => {
  const state = emptyState();
  const material = addMaterial(state, { title: "t", text: "x", expressions: [sample("lock in"), sample("give up")] }, NOW);
  assert.equal(dueExpressions(state, daysLater(30)).length, 0);
  recordPractice(state, [{ id: material.expressions[0].id, used: true, correct: true }], NOW);
  assert.equal(dueExpressions(state, NOW).length, 0);
  assert.deepEqual(dueExpressions(state, daysLater(30)).map((e) => e.phrase), ["lock in"]);
});

test("a backup carries the materials but never the keys or the sync token", () => {
  const state = emptyState();
  state.settings.claude.key = "sk-secret-claude";
  state.settings.deepseek.key = "sk-secret-deepseek";
  state.settings.azure.key = "sk-secret-azure";
  state.settings.sync.token = "sk-secret-token";
  addMaterial(state, { title: "My video", text: "x", expressions: [sample("lock in")] }, NOW);
  const backup = exportBackup(state);
  assert.ok(backup.includes("lock in"));
  assert.ok(!backup.includes("sk-secret"));
});

test("importing a backup restores materials on a fresh device and skips ones already present", () => {
  const source = emptyState();
  addMaterial(source, { title: "My video", text: "x", expressions: [sample("lock in")] }, NOW);
  const backup = exportBackup(source);
  const fresh = emptyState();
  assert.equal(importBackup(fresh, backup).added, 1);
  assert.equal(fresh.materials[0].expressions[0].phrase, "lock in");
  assert.equal(importBackup(fresh, backup).added, 0);
  assert.equal(fresh.materials.length, 1);
});

test("text that is not one of our backups is refused", () => {
  assert.throws(() => importBackup(emptyState(), "not json"), /JSON/);
  assert.throws(() => importBackup(emptyState(), '{"materials":[]}'), /备份/);
});

// ---------- two copies of the data (two devices, or a device and a backup) ----------
const copyOf = (state) => parseBackup(exportBackup(state));

function deviceWithOneMaterial() {
  const state = emptyState();
  addMaterial(state, { title: "Shared", text: "x", expressions: [sample("lock in"), sample("give up")] }, NOW);
  return state;
}

test("a material that exists only in the other copy is added here, newest first", () => {
  const here = deviceWithOneMaterial();
  const there = emptyState();
  addMaterial(there, { title: "Newer, from the other device", text: "y", expressions: [sample("stick with")] }, daysLater(1));
  const merged = mergeMaterials(here, copyOf(there));
  assert.equal(merged.added, 1);
  assert.deepEqual(here.materials.map((m) => m.title), ["Newer, from the other device", "Shared"]);
  assert.equal(merged.ahead, true); // "Shared" is still missing over there
});

test("for an expression practised in both copies the more recent review is kept, whichever copy has it", () => {
  const phone = deviceWithOneMaterial();
  const computer = emptyState();
  mergeMaterials(computer, copyOf(phone));
  const id = phone.materials[0].expressions[0].id;
  recordPractice(phone, [{ id, used: true, correct: true }], daysLater(1));
  recordPractice(computer, [{ id, used: false, correct: false }], daysLater(3));
  const latest = copyOf(computer).materials[0].expressions[0].card;

  const intoPhone = mergeMaterials(phone, copyOf(computer));
  assert.deepEqual(phone.materials[0].expressions[0].card, latest);
  assert.deepEqual([intoPhone.changed, intoPhone.ahead], [true, false]);

  // The other way round: an older copy, where this expression was never practised, changes nothing here.
  const older = copyOf(phone);
  older.materials[0].expressions[0].card = null;
  const fromOlder = mergeMaterials(computer, older);
  assert.deepEqual(computer.materials[0].expressions[0].card, latest);
  assert.deepEqual([fromOlder.changed, fromOlder.ahead], [false, true]);
});

test("two copies that already agree have nothing to send each other", () => {
  const phone = deviceWithOneMaterial();
  recordPractice(phone, [{ id: phone.materials[0].expressions[0].id, used: true, correct: true }], NOW);
  const computer = emptyState();
  mergeMaterials(computer, copyOf(phone));
  assert.deepEqual(mergeMaterials(phone, copyOf(computer)), { added: 0, changed: false, ahead: false });
  assert.deepEqual(mergeMaterials(computer, copyOf(phone)), { added: 0, changed: false, ahead: false });
});

test("importing a backup of a material already here brings over its newer review progress", () => {
  const phone = deviceWithOneMaterial();
  const before = exportBackup(phone);
  recordPractice(phone, [{ id: phone.materials[0].expressions[1].id, used: true, correct: true }], daysLater(2));
  const restored = emptyState();
  importBackup(restored, before);
  const merged = importBackup(restored, exportBackup(phone));
  assert.equal(merged.added, 0);
  assert.equal(merged.changed, true);
  assert.deepEqual(dueExpressions(restored, daysLater(30)).map((e) => e.phrase), ["give up"]);
});

// ---------- deleting and filing ----------
test("a material deleted on one device is deleted on the other, and a copy that still holds it does not bring it back", () => {
  const phone = deviceWithOneMaterial();
  const computer = emptyState();
  mergeMaterials(computer, copyOf(phone));
  const takenBefore = exportBackup(computer);
  removeMaterial(phone, phone.materials[0].id);

  const intoComputer = mergeMaterials(computer, copyOf(phone));
  assert.deepEqual([computer.materials.length, intoComputer.changed, intoComputer.ahead], [0, true, false]);
  // The phone meets a copy that still holds it: it stays deleted here, and that copy has to be rewritten.
  const intoPhone = importBackup(phone, takenBefore);
  assert.deepEqual([phone.materials.length, intoPhone.added, intoPhone.changed, intoPhone.ahead], [0, 0, false, true]);
  // Once both know, there is nothing left to send.
  assert.deepEqual(mergeMaterials(phone, copyOf(computer)), { added: 0, changed: false, ahead: false });
  assert.ok(!exportBackup(phone).includes("Shared"));
});

test("a backup made before folders and deleting existed is still read", () => {
  const old = JSON.stringify({ app: "speaking-app", version: 1, materials: [{ id: "m1", title: "Old", text: "x", createdAt: NOW.toISOString(), expressions: [] }] });
  const state = emptyState();
  assert.equal(importBackup(state, old).added, 1);
  assert.deepEqual([folderOf(state.materials[0]), folders(state), state.removed], ["", [], []]);
});

test("the folders are those that hold a material, and of two moves of one material the later wins on both devices", () => {
  const phone = emptyState();
  const filed = addMaterial(phone, { title: "A", text: "x", expressions: [sample("lock in")], folder: "YouTube" }, NOW);
  const loose = addMaterial(phone, { title: "B", text: "x", expressions: [sample("give up")] }, NOW);
  const computer = emptyState();
  mergeMaterials(computer, copyOf(phone));
  assert.deepEqual(folders(computer), ["YouTube"]);

  moveMaterial(phone, filed.id, "播客", daysLater(1));
  moveMaterial(computer, filed.id, "TED", daysLater(2));
  const earlierMove = copyOf(phone);
  const intoPhone = mergeMaterials(phone, copyOf(computer));
  assert.deepEqual([folders(phone), intoPhone.changed, intoPhone.ahead], [["TED"], true, false]);
  const intoComputer = mergeMaterials(computer, earlierMove);
  assert.deepEqual([folders(computer), intoComputer.changed, intoComputer.ahead], [["TED"], false, true]);

  // Chinese names come before Latin ones, and a folder goes when its last material leaves it.
  moveMaterial(phone, loose.id, "播客", daysLater(3));
  assert.deepEqual(folders(phone), ["播客", "TED"]);
  moveMaterial(phone, filed.id, "", daysLater(3));
  assert.deepEqual(folders(phone), ["播客"]);
});

// ---------- read-aloud ----------
test("text sent to a cloud voice cannot break out of its markup", () => {
  const ssml = ssmlFor(`Tom & Jerry said "<break/>" isn't it`, "en-US-AvaNeural", 0.9);
  assert.equal(ssml.split("<").length, '<speak><voice><prosody></prosody></voice></speak>'.split("<").length);
  assert.ok(ssml.includes('<voice name="en-US-AvaNeural"><prosody rate="0.9">Tom &#38; Jerry said &#34;&#60;break/&#62;&#34; isn&#39;t it</prosody>'));
});

test("a region is accepted as the Azure portal shows it", () => {
  assert.equal(regionId("Australia East"), "australiaeast");
  assert.equal(regionId(" eastus2 "), "eastus2");
});

test("a natural-sounding built-in voice is preferred, and an ordinary list keeps the browser's default", () => {
  const voice = (name, lang, voiceURI = name) => ({ name, lang, voiceURI });
  const ordinary = [voice("Microsoft David - English (United States)", "en-US"), voice("Samantha", "en-US", "com.apple.voice.compact.en-US.Samantha")];
  assert.equal(bestVoice(ordinary), null);
  const natural = voice("Microsoft Ava Online (Natural) - English (United States)", "en-US");
  const naturalBritish = voice("Microsoft Sonia Online (Natural) - English (United Kingdom)", "en-GB");
  const enhanced = voice("Ava", "en-US", "com.apple.voice.enhanced.en-US.Ava");
  assert.equal(bestVoice([...ordinary, enhanced]), enhanced);
  assert.equal(bestVoice([...ordinary, enhanced, naturalBritish, natural]), natural);
});

test("a long text is cut between sentences into pieces of a sentence or two, and nothing is lost", () => {
  const first = "I was out of my depth when I first moved here.";
  const second = "It took me a month to get the hang of the buses, the shops and the way people talk.";
  const third = "Now I feel at home.";
  assert.deepEqual(chunks(first), [first]);
  assert.deepEqual(chunks(`${first} ${second} ${third}`), [first, `${second} ${third}`]);
  // A full stop inside a number is not the end of a sentence, and a short opener stays with what follows.
  assert.deepEqual(chunks('It costs 3.5 dollars. "Really?" she said.'), ['It costs 3.5 dollars. "Really?" she said.']);
  assert.deepEqual(chunks("  "), []);
});

test("one sentence longer than the engine can read in one go is cut at its commas", () => {
  const clause = "and then we walked along the river for a while, ";
  const long = `We got up early, ${clause.repeat(8)}and went home.`;
  const parts = chunks(long);
  assert.ok(parts.length > 1);
  assert.ok(parts.every((part) => part.length <= 300));
  assert.equal(parts.join(" "), long);
});

// ---------- a recording on its way to the model ----------
const tone = (pitch, rate, seconds = 1) => Float32Array.from({ length: rate * seconds }, (_, i) => Math.sin((2 * Math.PI * pitch * i) / rate));
const level = (samples) => Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length);
const crossings = (samples) => samples.reduce((count, sample, i) => count + (i > 0 && sample >= 0 !== samples[i - 1] >= 0), 0);

test("a recording brought down to the model's rate lasts as long and keeps the pitches of speech as loud as they were", () => {
  for (const [pitch, from] of [[200, 44100], [1000, 44100], [4000, 44100], [1000, 48000]]) {
    const lower = resample(tone(pitch, from), from);
    assert.equal(lower.length, 16000, `${pitch} Hz from ${from}`);
    assert.ok(Math.abs(level(lower) - Math.SQRT1_2) < 0.02, `${pitch} Hz from ${from} came out at level ${level(lower)}`);
    assert.ok(Math.abs(crossings(lower) - 2 * pitch) <= 2, `${pitch} Hz from ${from} came out at another pitch`);
  }
});

test("a pitch too high for the model's rate is taken out rather than turned into a lower one", () => {
  assert.ok(level(resample(tone(12000, 44100), 44100)) < 0.01);
  assert.ok(level(resample(tone(15000, 48000), 48000)) < 0.01);
});

test("a recording slower than the model's rate, as from a Bluetooth headset, is brought up to it with its pitch kept", () => {
  const higher = resample(tone(1000, 8000), 8000);
  assert.equal(higher.length, 16000);
  assert.ok(Math.abs(level(higher) - Math.SQRT1_2) < 0.05, `came out at level ${level(higher)}`);
  assert.ok(Math.abs(crossings(higher) - 2000) <= 2);
});

test("a recording already at the model's rate is passed on untouched", () => {
  const samples = tone(1000, 16000);
  assert.equal(resample(samples, 16000), samples);
});

test("a recording counts as silent only when no sample rises above the faintest hiss", () => {
  assert.equal(audible(new Float32Array(1000)), false);
  assert.equal(audible(new Float32Array(1000).fill(0.005)), false);
  const click = new Float32Array(1000);
  click[500] = -0.2;
  assert.equal(audible(click), true);
});

// A minute and ten seconds of talk at a rate that keeps the test quick, silent only during the given pauses.
const TALK_RATE = 1000;
function talk(pauses, seconds = 70) {
  const samples = tone(100, TALK_RATE, seconds);
  for (const [from, to] of pauses) samples.fill(0, from * TALK_RATE, to * TALK_RATE);
  return samples;
}
const lengths = (parts) => parts.map((part) => part.length / TALK_RATE);

test("a recording the model can take in at once is passed on whole", () => {
  const samples = talk([[10, 10.5]], 29);
  const parts = stretches(samples, TALK_RATE);
  assert.equal(parts.length, 1);
  assert.equal(parts[0].length, samples.length);
});

test("a longer recording is cut in the pauses, into stretches the model can take in, with nothing lost or repeated", () => {
  const samples = talk([[12, 12.4], [26, 26.4], [41, 41.4], [55, 55.4]]);
  const parts = stretches(samples, TALK_RATE);
  const [first, second, third] = lengths(parts);
  assert.equal(parts.length, 3);
  assert.ok(first > 26 && first < 26.4, `first cut at ${first} s`);
  assert.ok(first + second > 55 && first + second < 55.4, `second cut at ${first + second} s`);
  assert.ok(Math.max(first, second, third) <= 30);
  assert.deepEqual(Float32Array.from(parts.flatMap((part) => [...part])), samples);
});

test("a long recording without a single pause is still cut into stretches the model can take in", () => {
  const samples = talk([]);
  const parts = stretches(samples, TALK_RATE);
  assert.ok(Math.max(...lengths(parts)) <= 30);
  assert.ok(Math.min(...lengths(parts)) >= 10);
  assert.equal(parts.reduce((length, part) => length + part.length, 0), samples.length);
});

test("the model's notes of sounds that are not speech are left out of the text", () => {
  assert.equal(tidy(" I was out of my depth. [BLANK_AUDIO]"), "I was out of my depth.");
  assert.equal(tidy(" (music) Well,  it took a month. [ Silence ]"), "Well, it took a month.");
  assert.equal(tidy(" [BLANK_AUDIO]"), "");
});
