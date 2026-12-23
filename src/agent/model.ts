// The LLM behind Genie, chosen by environment variables so it can be swapped without code changes.
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import type { LanguageModelV4, LanguageModelV4CallOptions } from "@ai-sdk/provider";

export type Provider = "gemini" | "groq" | "openrouter";
const DEFAULT_MODEL: Record<Provider, string> = {
  gemini: "gemini-3.5-flash-lite",
  groq: "openai/gpt-oss-120b",
  openrouter: "google/gemini-3.5-flash-lite",
};
// Tried in order when the main model is rate-limited or overloaded. Free-tier quotas are per model,
// so one exhausted model doesn't take Genie down. Entries may name another provider ("groq:openai/gpt-oss-120b");
// those are used only when that provider's key is set. Override with LLM_FALLBACK_MODELS (comma list, or "none").
const DEFAULT_FALLBACKS: Record<Provider, string[]> = {
  gemini: ["gemini-3.1-flash-lite", "gemini-3-flash-preview", "groq:openai/gpt-oss-120b"],
  groq: ["openai/gpt-oss-20b", "gemini:gemini-3.1-flash-lite"],
  openrouter: [],
};
const KEY_VAR: Record<Provider, string> = { gemini: "GEMINI_API_KEY", groq: "GROQ_API_KEY", openrouter: "OPENROUTER_API_KEY" };

export function llmSettings() {
  const provider = (process.env.LLM_PROVIDER ?? "gemini") as Provider;
  if (!(provider in DEFAULT_MODEL)) throw new Error(`LLM_PROVIDER must be gemini, groq or openrouter, got ${provider}`);
  const modelId = process.env.LLM_MODEL || DEFAULT_MODEL[provider];
  const env = process.env.LLM_FALLBACK_MODELS?.trim();
  const fallbacks = (env === undefined || env === "" ? DEFAULT_FALLBACKS[provider] : env === "none" ? [] : env.split(","))
    .map((m) => m.trim()).filter(Boolean)
    .map((m) => {
      const [p, ...rest] = m.split(":");
      return p && p in DEFAULT_MODEL && rest.length ? { provider: p as Provider, modelId: rest.join(":") } : { provider, modelId: m };
    })
    .filter((f) => !(f.provider === provider && f.modelId === modelId) && Boolean(process.env[KEY_VAR[f.provider]]));
  const apiKey = process.env[KEY_VAR[provider]];
  return { provider, modelId, fallbacks, apiKey, keyVar: KEY_VAR[provider] };
}

function providerModel(provider: Provider, apiKey: string | undefined, id: string): LanguageModelV4 {
  switch (provider) {
    case "gemini": return createGoogleGenerativeAI({ apiKey })(id) as unknown as LanguageModelV4;
    case "groq": return createGroq({ apiKey })(id) as unknown as LanguageModelV4;
    case "openrouter": return createOpenRouter({ apiKey })(id) as unknown as LanguageModelV4;
  }
}

/** Rate limits, quota and overload: worth trying another model. Bad requests and bad keys are not. */
export function shouldFallBack(error: unknown): boolean {
  const e = error as { statusCode?: number; message?: string };
  return e?.statusCode === 429 || e?.statusCode === 503 || e?.statusCode === 500 || /quota|rate.?limit|overloaded|high demand|resource.?exhausted/i.test(e?.message ?? "");
}

/**
 * A model that tries each underlying model in order. The switch happens before any output is streamed
 * (the provider reports 429/503 when the request starts), so a reply never mixes two models.
 * One instance per chat turn; `used` lists the models that answered in this turn.
 */
export class FallbackModel implements LanguageModelV4 {
  readonly specificationVersion = "v4" as const;
  readonly provider: string;
  readonly modelId: string;
  readonly supportedUrls: LanguageModelV4["supportedUrls"];
  readonly used = new Set<string>();
  /** `labels[i]` names models[i] in logs and metadata, e.g. "groq:openai/gpt-oss-120b". */
  constructor(private readonly models: LanguageModelV4[], private readonly labels: string[] = models.map((m) => m.modelId)) {
    this.provider = models[0]!.provider;
    this.modelId = models[0]!.modelId;
    this.supportedUrls = models[0]!.supportedUrls;
  }
  private async attempt<T>(run: (m: LanguageModelV4) => PromiseLike<T>): Promise<T> {
    let last: unknown;
    for (const [i, m] of this.models.entries()) {
      try {
        const out = await run(m);
        this.used.add(this.labels[i]!);
        return out;
      } catch (e) {
        last = e;
        if (i === this.models.length - 1 || !shouldFallBack(e)) throw e;
        console.warn(`LLM ${this.labels[i]} unavailable (${(e as { statusCode?: number }).statusCode ?? "error"}); trying ${this.labels[i + 1]}`);
      }
    }
    throw last;
  }
  doGenerate(options: LanguageModelV4CallOptions) { return this.attempt((m) => m.doGenerate(options)); }
  doStream(options: LanguageModelV4CallOptions) { return this.attempt((m) => m.doStream(options)); }
}

export function genieModel(): FallbackModel {
  const { provider, modelId, fallbacks, apiKey } = llmSettings();
  const chain = [{ provider, modelId }, ...fallbacks];
  return new FallbackModel(
    chain.map((c) => providerModel(c.provider, c.provider === provider ? apiKey : process.env[KEY_VAR[c.provider]], c.modelId)),
    chain.map((c) => `${c.provider}:${c.modelId}`),
  );
}
