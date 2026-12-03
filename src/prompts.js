// The three model tasks: prompt text plus the JSON shape each one must return.
const obj = (properties) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const str = { type: "string" };
const bool = { type: "boolean" };
const list = (items) => ({ type: "array", items });

const SYSTEM =
  "You are an English speaking coach for a Chinese-speaking learner at an intermediate level. " +
  "Explanations are written in Simplified Chinese; English examples are natural spoken English. " +
  "Reply with one JSON object only, with no text before or after it.";

export function extractTask(transcript) {
  return {
    system: SYSTEM,
    schema: obj({
      expressions: list(
        obj({ phrase: str, meaning_zh: str, usage_zh: str, example: str, everyday: bool }),
      ),
    }),
    shape:
      '{"expressions":[{"phrase":"...","meaning_zh":"...","usage_zh":"...","example":"...","everyday":true}]}',
    user:
      "Below is the transcript of a video the learner is about to watch. Pick the 12 to 18 expressions " +
      "most worth learning for speaking: idioms, phrasal verbs, collocations and informal phrases that a " +
      "learner would not produce on their own. Skip single common words and names.\n" +
      "For each one give: phrase (dictionary form), meaning_zh (short Chinese meaning), usage_zh (one " +
      "Chinese sentence on when and how it is used), example (a new spoken sentence, not copied from the " +
      "transcript), everyday (true if it is useful in daily conversation).\n\n" +
      `<transcript>\n${transcript}\n</transcript>`,
  };
}

export function questionsTask(phrases) {
  return {
    system: SYSTEM,
    schema: obj({ questions: list(str) }),
    shape: '{"questions":["...","...","...","...","..."]}',
    user:
      "The learner wants to practise these expressions by speaking:\n" +
      phrases.map((p) => `- ${p}`).join("\n") +
      "\n\nWrite 5 open questions in English about everyday life, study or work. Each question must be " +
      "answerable from personal experience in about one minute, and must make it natural to use the " +
      "expressions above. Do not include the expressions in the questions.",
  };
}

export function feedbackTask({ question, phrases, answer }) {
  return {
    system: SYSTEM,
    schema: obj({
      overall_zh: str,
      corrections: list(obj({ original: str, better: str, why_zh: str })),
      better_version: str,
      targets: list(obj({ phrase: str, used: bool, correct: bool, note_zh: str })),
    }),
    shape:
      '{"overall_zh":"...","corrections":[{"original":"...","better":"...","why_zh":"..."}],' +
      '"better_version":"...","targets":[{"phrase":"...","used":true,"correct":true,"note_zh":"..."}]}',
    user:
      `Question: ${question}\n\nTarget expressions:\n${phrases.map((p) => `- ${p}`).join("\n")}\n\n` +
      `The learner answered by voice (dictated, so ignore punctuation and capitalisation):\n<answer>\n${answer}\n</answer>\n\n` +
      "Give feedback. overall_zh: two sentences in Chinese, what was good and the main thing to fix. " +
      "corrections: each real mistake or unnatural phrase (original as the learner said it, better, " +
      "why_zh in Chinese); at most 6, most important first; empty if there are none. " +
      "better_version: the learner's own answer rewritten as natural spoken English at their level, " +
      "using the target expressions, about the same length. " +
      "targets: one entry per target expression, in the same order, with phrase copied exactly; used is " +
      "true if the learner used it, correct is true if that use was right, note_zh says how to use it " +
      "better or how it could have fitted in.",
  };
}
