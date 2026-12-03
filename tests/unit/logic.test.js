import assert from "node:assert/strict";
import { test } from "node:test";
import { ModelError, parseJsonLoose } from "../../src/llm.js";
import { gradeFor, isDue, review } from "../../src/schedule.js";
import { addMaterial, dueExpressions, emptyState, exportBackup, importBackup, mergeMaterials, parseBackup, recordPractice } from "../../src/state.js";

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

test("only practised expressions appear in review, and only once they are due", () => {
  const state = emptyState();
  const material = addMaterial(state, { title: "t", text: "x", expressions: [sample("lock in"), sample("give up")] }, NOW);
  assert.equal(dueExpressions(state, daysLater(30)).length, 0);
  recordPractice(state, [{ id: material.expressions[0].id, used: true, correct: true }], NOW);
  assert.equal(dueExpressions(state, NOW).length, 0);
  assert.deepEqual(dueExpressions(state, daysLater(30)).map((e) => e.phrase), ["lock in"]);
});

test("a backup carries the materials but never the API keys", () => {
  const state = emptyState();
  state.settings.claude.key = "sk-secret-claude";
  state.settings.deepseek.key = "sk-secret-deepseek";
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
  const latest = copyOf(computer)[0].expressions[0].card;

  const intoPhone = mergeMaterials(phone, copyOf(computer));
  assert.deepEqual(phone.materials[0].expressions[0].card, latest);
  assert.deepEqual([intoPhone.changed, intoPhone.ahead], [true, false]);

  // The other way round: an older copy, where this expression was never practised, changes nothing here.
  const older = copyOf(phone);
  older[0].expressions[0].card = null;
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
