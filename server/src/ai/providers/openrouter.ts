import { config } from "../../config.js";
import type { Question } from "../../types.js";
import { type Brief, ModelOutput, OUTPUT_JSON_SCHEMA, type RawQuestion, briefCount, briefMessages, extractJson, validateQuestions, withCount } from "../quizSpec.js";

const API = "https://openrouter.ai/api/v1";
const CATALOG_TTL_MS = 10 * 60_000;
const PER_MODEL_TIMEOUT_MS = 60_000;
const ROUTER_MODEL = "openrouter/free"; // OpenRouter's own free-model router, tried last

interface CatalogModel {
  id: string;
  context_length?: number;
  pricing?: { prompt?: string; completion?: string };
  architecture?: { output_modalities?: string[] };
  supported_parameters?: string[];
}
interface FreeModel {
  id: string;
  output: "json_schema" | "json_object" | "prompt"; // strongest output control the model supports
}

let catalog: { at: number; models: FreeModel[] } | null = null;

/**
 * Models that just failed are moved to the back of the queue (not removed), so a busy or
 * incompatible model doesn't slow down every request but is still tried as a last resort.
 * Rate limits (429) cool down for 2 minutes; hard errors (4xx/5xx, bad output) for 15.
 */
const cooldownUntil = new Map<string, number>();
function coolDown(model: string, error: string) {
  const minutes = /HTTP 429/.test(error) ? 2 : 15;
  cooldownUntil.set(model, Date.now() + minutes * 60_000);
}
const isCooling = (model: string) => (cooldownUntil.get(model) ?? 0) > Date.now();

/**
 * Every free, text-output model currently on OpenRouter, discovered live (the free list
 * changes often, so it is never hard-coded). Ordered so the most controllable models go first:
 * schema-constrained output, then JSON mode, then plain prompting; the router goes last.
 * OPENROUTER_MODELS (comma-separated) pins an explicit list instead.
 */
export async function freeModels(): Promise<FreeModel[]> {
  if (config.openRouterModels.length) return config.openRouterModels.map((id) => ({ id, output: "json_object" as const }));
  if (catalog && Date.now() - catalog.at < CATALOG_TTL_MS) return catalog.models;

  const res = await fetch(`${API}/models`, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`model catalog: HTTP ${res.status}`);
  const { data } = (await res.json()) as { data: CatalogModel[] };

  const rank = { json_schema: 0, json_object: 1, prompt: 2 } as const;
  const models = data
    .filter((m) => Number(m.pricing?.prompt) === 0 && Number(m.pricing?.completion) === 0)
    .filter((m) => {
      const out = m.architecture?.output_modalities ?? ["text"];
      return out.length === 1 && out[0] === "text"; // skip audio/image generators
    })
    .map((m): FreeModel & { ctx: number; router: boolean } => {
      const params = m.supported_parameters ?? [];
      const output = params.includes("structured_outputs") ? "json_schema" : params.includes("response_format") ? "json_object" : "prompt";
      return { id: m.id, output, ctx: m.context_length ?? 0, router: m.id === ROUTER_MODEL };
    })
    .sort((a, b) => Number(a.router) - Number(b.router) || rank[a.output] - rank[b.output] || b.ctx - a.ctx)
    .map(({ id, output }) => ({ id, output }));

  catalog = { at: Date.now(), models };
  return models;
}

export interface Attempt { model: string; ok: boolean; valid?: number; error?: string; ms: number }

/**
 * Try free models one after another until enough valid questions are collected. A model that
 * is rate-limited, down, slow, or returns unusable output just moves us to the next one, and
 * partial results are kept and topped up by the next model.
 */
export async function generateWithOpenRouter(brief: Brief): Promise<{ questions: Question[]; models: string[]; attempts: Attempt[]; ungrounded: number }> {
  const all = await freeModels();
  const models = [...all.filter((m) => !isCooling(m.id)), ...all.filter((m) => isCooling(m.id))];
  if (models.length === 0) throw new Error("OpenRouter lists no free text models right now");

  const collected: Question[] = [];
  const seen = new Set<string>();
  const used: string[] = [];
  const attempts: Attempt[] = [];
  let ungrounded = 0;
  const target = briefCount(brief);

  for (const model of models) {
    const need = target - collected.length;
    if (need <= 0) break;
    const started = Date.now();
    try {
      const raw = await callModel(model, withCount(brief, need));
      const report = validateQuestions(raw, brief);
      ungrounded += report.rejected.ungrounded;
      const fresh = report.questions.filter((q) => {
        const key = q.text.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      collected.push(...fresh.slice(0, need));
      if (fresh.length) used.push(model.id);
      attempts.push({ model: model.id, ok: fresh.length > 0, valid: fresh.length, ms: Date.now() - started });
      if (fresh.length === 0) coolDown(model.id, "no valid questions");
      console.log(`[ai] ${model.id}: ${fresh.length}/${need} valid in ${Date.now() - started}ms`);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      attempts.push({ model: model.id, ok: false, error, ms: Date.now() - started });
      coolDown(model.id, error);
      console.warn(`[ai] ${model.id} failed: ${error}`);
    }
  }
  return { questions: collected, models: used, attempts, ungrounded };
}

export async function callModel(model: FreeModel, brief: Brief): Promise<RawQuestion[]> {
  const { system, user } = briefMessages(brief);
  const body: Record<string, unknown> = {
    model: model.id,
    messages: [
      { role: "system", content: `${system}\nReply with only a JSON object of the form {"questions":[{"text":"…","options":["…","…","…","…"],"correctIndex":0,"explanation":"…","sourceQuote":"…"}]}.` },
      { role: "user", content: user },
    ],
    max_tokens: 6000,
    temperature: brief.kind === "material" ? 0.3 : 0.7,
  };
  if (model.output === "json_schema") {
    body.response_format = { type: "json_schema", json_schema: { name: "quiz", strict: true, schema: OUTPUT_JSON_SCHEMA } };
  } else if (model.output === "json_object") {
    body.response_format = { type: "json_object" };
  }

  const res = await fetch(`${API}/chat/completions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${config.openRouterApiKey}`,
      "content-type": "application/json",
      "x-title": "Live Quiz",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(PER_MODEL_TIMEOUT_MS),
  });
  const data = (await res.json().catch(() => ({}))) as {
    error?: { message?: string; code?: number };
    choices?: { message?: { content?: string | null } }[];
  };
  if (!res.ok || data.error) throw new Error(`HTTP ${res.status}: ${data.error?.message ?? "request failed"}`);
  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new Error("empty reply");
  const parsed = ModelOutput.safeParse(extractJson(content));
  if (!parsed.success) throw new Error("reply did not match the quiz shape");
  return parsed.data.questions;
}
