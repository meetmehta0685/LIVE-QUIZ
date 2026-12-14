/**
 * Probe every free OpenRouter model once and report which can produce valid quiz questions.
 *   npm run probe-models -w server
 * (Uses free-tier requests: OpenRouter allows a limited number of free calls per day.)
 */
import { callModel, freeModels } from "../src/ai/providers/openrouter.js";
import { validateQuestions } from "../src/ai/quizSpec.js";

const models = await freeModels();
console.log(`${models.length} free text models, in the order the app tries them:\n`);
const results = await Promise.all(
  models.map(async (m) => {
    const t = Date.now();
    try {
      const raw = await callModel(m, { kind: "topic", req: { topic: "world geography", count: 2, difficulty: "easy" } });
      const valid = validateQuestions(raw).questions.length;
      return { model: m.id, mode: m.output, status: valid ? `OK  ${valid}/2 valid` : "no valid questions", ms: Date.now() - t };
    } catch (e) {
      return { model: m.id, mode: m.output, status: `FAIL ${(e as Error).message.slice(0, 70)}`, ms: Date.now() - t };
    }
  }),
);
for (const r of results) console.log(`${r.model.padEnd(48)} ${r.mode.padEnd(12)} ${String(r.ms).padStart(6)}ms  ${r.status}`);
