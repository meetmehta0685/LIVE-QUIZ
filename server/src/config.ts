try {
  process.loadEnvFile(".env");
} catch {
  /* no .env: fine, env vars or defaults */
}

export const config = {
  port: Number(process.env.PORT ?? 4000),
  redisUrl: process.env.REDIS_URL || undefined,
  databaseUrl: process.env.DATABASE_URL || undefined,
  openRouterApiKey: process.env.OPENROUTER_API_KEY || undefined,
  /** Optional comma-separated override; by default every free model is discovered live. */
  openRouterModels: (process.env.OPENROUTER_MODELS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  anthropicModel: process.env.ANTHROPIC_MODEL || "claude-opus-5-5",
  timing: {
    /** Answer window every player sees. */
    questionMs: 10_000,
    /** Question is pushed this long before it is revealed, so slow phones receive it in time. */
    leadMs: 1_500,
    /** Server-side tolerance for answers in flight at the deadline (network, not thinking time). */
    graceMs: 300,
  },
};

export type Timing = typeof config.timing;
