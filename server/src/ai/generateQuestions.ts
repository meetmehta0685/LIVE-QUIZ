import { config } from "../config.js";
import type { Question } from "../types.js";
import { generateWithClaude } from "./providers/anthropic.js";
import { generateWithOpenRouter } from "./providers/openrouter.js";
import { sampleBank } from "./questionBank.js";
import { type Brief, briefCount, withCount } from "./quizSpec.js";

export { GenerateRequest, MaterialRequest, QuestionSchema } from "./quizSpec.js";

/**
 * AI is used for content authoring only, before the show, with a human (the host) reviewing
 * the result. It is never on the live path and never involved in scoring: correct answers are
 * fixed before a question goes out, and scoring is deterministic server code.
 *
 * Provider order: OpenRouter free models (every one, in turn) -> Claude (if configured) ->
 * built-in bank, only for topic briefs and only when no model at all produced valid questions.
 * Material briefs never fall back to the bank: generic trivia is not what a teacher asked for.
 */
export interface GenerateResult {
  questions: Question[];
  source: "ai" | "bank";
  models?: string[];
  warning?: string;
}

export async function generateQuestions(brief: Brief): Promise<GenerateResult> {
  const target = briefCount(brief);
  let questions: Question[] = [];
  const models: string[] = [];
  const problems: string[] = [];
  let ungrounded = 0;

  if (config.openRouterApiKey) {
    try {
      const r = await generateWithOpenRouter(brief);
      questions = r.questions;
      models.push(...r.models);
      ungrounded += r.ungrounded;
      if (questions.length < target) problems.push(`${r.attempts.length} free models tried`);
    } catch (err) {
      problems.push(`OpenRouter: ${(err as Error).message}`);
    }
  }

  if (questions.length < target && process.env.ANTHROPIC_API_KEY) {
    try {
      const extra = await generateWithClaude(withCount(brief, target - questions.length));
      ungrounded += extra.rejected.ungrounded;
      questions.push(...extra.questions.slice(0, target - questions.length));
      if (extra.questions.length) models.push(config.anthropicModel);
    } catch (err) {
      problems.push(`Claude: ${(err as Error).message}`);
    }
  }

  if (!config.openRouterApiKey && !process.env.ANTHROPIC_API_KEY) problems.push("no AI key configured (set OPENROUTER_API_KEY)");
  if (ungrounded) problems.push(`${ungrounded} question(s) dropped because their quoted evidence was not found in the material`);

  if (questions.length === 0) {
    if (brief.kind === "material") {
      return { questions: [], source: "ai", models, warning: `Couldn't draft questions from this material (${problems.join("; ")}). Try again, or narrow the focus.` };
    }
    const warning = `AI unavailable (${problems.join("; ")}); using the built-in question bank.`;
    console.warn("[ai]", warning);
    return { questions: sampleBank(target), source: "bank", warning };
  }
  return {
    questions,
    source: "ai",
    models,
    warning: questions.length < target ? `Only ${questions.length} of ${target} questions passed validation (${problems.join("; ")}).` : undefined,
  };
}
