import { config } from "../config.js";
import type { Question } from "../types.js";
import { generateWithClaude } from "./providers/anthropic.js";
import { generateWithOpenRouter } from "./providers/openrouter.js";
import { sampleBank } from "./questionBank.js";
import type { GenerateRequest } from "./quizSpec.js";

export { GenerateRequest, QuestionSchema } from "./quizSpec.js";

/**
 * AI is used for content authoring only, before the show, with a human (the host) reviewing
 * the result. It is never on the live path and never involved in scoring: correct answers are
 * fixed before a question goes out, and scoring is deterministic server code.
 *
 * Provider order: OpenRouter free models (every one, in turn) -> Claude (if configured) ->
 * built-in bank only when no model at all could produce valid questions.
 */
export interface GenerateResult {
  questions: Question[];
  source: "ai" | "bank";
  models?: string[];
  warning?: string;
}

export async function generateQuestions(req: GenerateRequest): Promise<GenerateResult> {
  let questions: Question[] = [];
  let models: string[] = [];
  const problems: string[] = [];

  if (config.openRouterApiKey) {
    try {
      const r = await generateWithOpenRouter(req);
      questions = r.questions;
      models = r.models;
      if (questions.length < req.count) problems.push(`${r.attempts.length} free models tried, ${questions.length}/${req.count} valid questions`);
    } catch (err) {
      problems.push(`OpenRouter: ${(err as Error).message}`);
    }
  }

  if (questions.length < req.count && process.env.ANTHROPIC_API_KEY) {
    try {
      const extra = await generateWithClaude({ ...req, count: req.count - questions.length });
      questions.push(...extra.slice(0, req.count - questions.length));
      if (extra.length) models.push(config.anthropicModel);
    } catch (err) {
      problems.push(`Claude: ${(err as Error).message}`);
    }
  }

  if (!config.openRouterApiKey && !process.env.ANTHROPIC_API_KEY) {
    problems.push("no AI key configured (set OPENROUTER_API_KEY)");
  }

  if (questions.length === 0) {
    const warning = `AI unavailable (${problems.join("; ")}); using the built-in question bank.`;
    console.warn("[ai]", warning);
    return { questions: sampleBank(req.count), source: "bank", warning };
  }
  return {
    questions,
    source: "ai",
    models,
    warning: questions.length < req.count ? `Only ${questions.length} of ${req.count} questions passed validation (${problems.join("; ")}).` : undefined,
  };
}
