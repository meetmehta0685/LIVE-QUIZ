import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { config } from "../../config.js";
import { type Brief, ModelOutput, briefMessages, validateQuestions } from "../quizSpec.js";

let client: Anthropic | null = null;

/** Optional provider, used when ANTHROPIC_API_KEY is set and the free models could not fill the quiz. */
export async function generateWithClaude(brief: Brief) {
  client ??= new Anthropic({ timeout: 90_000, maxRetries: 1 });
  const { system, user } = briefMessages(brief);
  const response = await client.messages.parse({
    model: config.anthropicModel,
    max_tokens: 16000,
    output_config: { format: zodOutputFormat(ModelOutput), effort: "low" },
    system,
    messages: [{ role: "user", content: user }],
  });
  if (response.stop_reason === "refusal") throw new Error("Claude declined this request");
  if (!response.parsed_output) throw new Error("Claude response could not be parsed");
  return validateQuestions(response.parsed_output.questions, brief);
}
