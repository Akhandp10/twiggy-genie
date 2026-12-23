// The LLM behind Genie, chosen by environment variables so it can be swapped without code changes.
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import type { LanguageModel } from "ai";

export type Provider = "gemini" | "groq" | "openrouter";
const DEFAULT_MODEL: Record<Provider, string> = {
  gemini: "gemini-3.5-flash-lite",
  groq: "openai/gpt-oss-120b",
  openrouter: "google/gemini-3.5-flash-lite",
};
const KEY_VAR: Record<Provider, string> = { gemini: "GEMINI_API_KEY", groq: "GROQ_API_KEY", openrouter: "OPENROUTER_API_KEY" };

export function llmSettings() {
  const provider = (process.env.LLM_PROVIDER ?? "gemini") as Provider;
  if (!(provider in DEFAULT_MODEL)) throw new Error(`LLM_PROVIDER must be gemini, groq or openrouter, got ${provider}`);
  const modelId = process.env.LLM_MODEL || DEFAULT_MODEL[provider];
  const apiKey = process.env[KEY_VAR[provider]];
  return { provider, modelId, apiKey, keyVar: KEY_VAR[provider] };
}

export function genieModel(): LanguageModel {
  const { provider, modelId, apiKey } = llmSettings();
  switch (provider) {
    case "gemini": return createGoogleGenerativeAI({ apiKey })(modelId);
    case "groq": return createGroq({ apiKey })(modelId);
    case "openrouter": return createOpenRouter({ apiKey })(modelId);
  }
}
