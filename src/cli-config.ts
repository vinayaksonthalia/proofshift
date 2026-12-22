import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ALLOWED_FREE_GROQ_MODELS, assertFreeRoute, type TirionFallbackRoute, type TirionRoute } from "./worker.ts";

export function route(prefix: "AGENT" | "WORKER"): TirionRoute {
  const provider = process.env[`FALSEGREEN_${prefix}_PROVIDER`] ?? "ollama";
  if (provider !== "ollama" && provider !== "groq" && provider !== "openrouter") throw new Error("Invalid model provider");
  const defaults = { ollama: "gemma4:12b-mlx", groq: "openai/gpt-oss-120b", openrouter: "z-ai/glm-5.3:free" };
  const selected: TirionRoute = {
    provider, model: process.env[`FALSEGREEN_${prefix}_MODEL`] || defaults[provider],
    apiKey: provider === "groq" ? process.env.GROQ_API_KEY : provider === "openrouter" ? process.env.OPENROUTER_API_KEY : undefined,
  };
  assertFreeRoute(selected);
  const rawFallback = process.env[`FALSEGREEN_${prefix}_FALLBACK_MODEL`]?.trim();
  if (rawFallback) {
    const models = rawFallback.split(",").map(item => item.trim());
    if (models.some(item => !item)) {
      throw new Error("Fallback model list contains an empty entry");
    }
    if (prefix !== "WORKER" && models.length > 1) {
      throw new Error("Multiple fallback models are only supported for workers");
    }
    const seen = new Set<string>([`${selected.provider}::${selected.model}`]);
    const chain: TirionFallbackRoute[] = [];
    for (const model of models) {
      const groqWorkerFallback = prefix === "WORKER" && provider === "groq" &&
        (ALLOWED_FREE_GROQ_MODELS as readonly string[]).includes(model);
      const fallback: TirionFallbackRoute = groqWorkerFallback
        ? { provider: "groq", model, apiKey: process.env.GROQ_API_KEY }
        : { provider: "openrouter", model, apiKey: process.env.OPENROUTER_API_KEY };
      if (!groqWorkerFallback && (provider === "openrouter" || !model.endsWith(":free"))) {
        throw new Error("Fallback requires an authorized free model on a separate quota");
      }
      assertFreeRoute(fallback);
      const key = `${fallback.provider}::${fallback.model}`;
      if (seen.has(key)) {
        throw new Error("Fallback model must be unique and different from the primary route");
      }
      seen.add(key);
      chain.push(fallback);
    }
    if (chain.length === 1) selected.fallback = chain[0];
    else selected.fallbacks = chain;
  }
  return selected;
}

export function configureTirionHome(home: string, worker: TirionRoute) {
  const config = join(home, "config");
  mkdirSync(config, { recursive: true, mode: 0o700 });
  const authBlock = (provider: TirionRoute["provider"]) => {
    const auth = provider === "ollama" ? 'source = "none"' :
      'source = "environment"\nname = ' + JSON.stringify(provider === "groq" ? "GROQ_API_KEY" : "OPENROUTER_API_KEY");
    return [`[provider_profiles.${provider}.authentication.primary]`, auth];
  };
  const roles = ["build", "ask", "plan", "freehand", "orchestrate", "utility"];
  const providers = [...new Set([
    worker.provider,
    ...(worker.fallback ? [worker.fallback.provider] : []),
    ...(worker.fallbacks?.map(fallback => fallback.provider) ?? []),
  ])];
  writeFileSync(join(config, "user-settings.toml"), [
    `build_base_model_fallback = ${JSON.stringify(worker.model)}`,
    ...providers.flatMap(authBlock),
    "[model_profiles.falsegreen]", `provider_profile = "${worker.provider}"`, `base_model = ${JSON.stringify(worker.model)}`,
    "[roles]", ...roles.map(role => role + ' = "falsegreen"'),
    "[routing]", "enabled = false", "judge_enabled = false",
    "[memory]", "enabled = false", "[tools]", 'tool_descriptions = "compact_catalog"',
    "[index]", "enabled = false", "[subagents]", "enabled = false",
    "[telemetry]", "enabled = false", "[feedback]", "uploads_enabled = false",
    "",
  ].join("\n"), { mode: 0o600 });
  return home;
}
