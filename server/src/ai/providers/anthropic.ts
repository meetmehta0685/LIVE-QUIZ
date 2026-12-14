import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { config } from "../../config.js";
import type { Question } from "../../types.js";
import { type GenerateRequest, ModelOutput, SYSTEM_PROMPT, userPrompt, validateQuestions } from "../quizSpec.js";

let client: Anthropic | null = null;

/** Optional provider, used when ANTHROPIC_API_KEY is set and OpenRouter is not configured. */
export async function generateWithClaude(req: GenerateRequest): Promise<Question[]> {
  client ??= new Anthropic({ timeout: 90_000, maxRetries: 1 });
  const response = await client.messages.parse({
    model: config.anthropicModel,
    max_tokens: 16000,
    output_config: { format: zodOutputFormat(ModelOutput), effort: "low" },
    system: SYSTEM_PROMPT,
    messages: [{ role: "user", content: userPrompt(req) }],
  });
  if (response.stop_reason === "refusal") throw new Error("Claude declined this topic");
  if (!response.parsed_output) throw new Error("Claude response could not be parsed");
  return validateQuestions(response.parsed_output.questions);
}
