import { describe, expect, it } from "vitest";
import { APICallError, type LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { simulateReadableStream, streamText } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { FallbackModel, llmSettings, shouldFallBack } from "../src/agent/model.js";

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } };
const apiError = (statusCode: number) => new APICallError({ message: `status ${statusCode}`, url: "x", requestBodyValues: {}, statusCode, isRetryable: false });
const failing = (id: string, statusCode: number) => new MockLanguageModelV4({ modelId: id, doStream: async () => { throw apiError(statusCode); } });
const answering = (id: string, text: string) => new MockLanguageModelV4({
  modelId: id,
  doStream: async () => ({ stream: simulateReadableStream<LanguageModelV4StreamPart>({ chunks: [
    { type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: text }, { type: "text-end", id: "t" },
    { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage },
  ] }) }),
});
const run = async (m: FallbackModel) => (await streamText({ model: m, prompt: "hi", maxRetries: 0 })).text;

describe("model fallback", () => {
  it("moves to the next model on a rate limit or overload, and records which one answered", async () => {
    const m = new FallbackModel([failing("main", 429), failing("second", 503), answering("third", "hello")]);
    expect(await run(m)).toBe("hello");
    expect([...m.used]).toEqual(["third"]);
  });

  it("does not hide real errors (bad request, bad key)", async () => {
    const m = new FallbackModel([failing("main", 400), answering("second", "never")]);
    await expect(run(m)).rejects.toThrow();
    expect(shouldFallBack(apiError(401))).toBe(false);
    expect(shouldFallBack(apiError(429))).toBe(true);
  });

  it("moves on when a model accepts the request but never starts answering", async () => {
    const hanging = new MockLanguageModelV4({ modelId: "hangs", doStream: async () => ({ stream: new ReadableStream<LanguageModelV4StreamPart>({ start(c) { c.enqueue({ type: "stream-start", warnings: [] }); } }) }) });
    const neverResponds = new MockLanguageModelV4({ modelId: "silent", doStream: () => new Promise(() => {}) });
    const m = new FallbackModel([hanging, neverResponds, answering("third", "hello")], undefined, 50);
    expect(await run(m)).toBe("hello");
    expect([...m.used]).toEqual(["third"]);
  });

  it("reports a stall as a timeout error when every model stalls, instead of ending silently", async () => {
    const neverResponds = new MockLanguageModelV4({ modelId: "silent", doStream: () => new Promise(() => {}) });
    const m = new FallbackModel([neverResponds], undefined, 50);
    const errors: string[] = [];
    for await (const part of streamText({ model: m, prompt: "hi", maxRetries: 0 }).fullStream) {
      if (part.type === "error") errors.push(String((part.error as Error).message));
    }
    expect(errors.join(" ")).toMatch(/did not start answering .*timeout/); // explainLlmError turns this into "took too long"
  });

  it("uses only the main model when it works", async () => {
    const m = new FallbackModel([answering("main", "ok"), answering("second", "no")]);
    expect(await run(m)).toBe("ok");
    expect([...m.used]).toEqual(["main"]);
  });
});

describe("fallback chain from env", () => {
  const withEnv = (vars: Record<string, string | undefined>, fn: () => void) => {
    const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
    Object.entries(vars).forEach(([k, v]) => (v === undefined ? delete process.env[k] : (process.env[k] = v)));
    try { fn(); } finally { Object.entries(saved).forEach(([k, v]) => (v === undefined ? delete process.env[k] : (process.env[k] = v))); }
  };
  it("adds Groq only when its key is set", () => {
    withEnv({ LLM_PROVIDER: "gemini", LLM_MODEL: "", LLM_FALLBACK_MODELS: "", GEMINI_API_KEY: "g", GROQ_API_KEY: "q" }, () => {
      expect(llmSettings().fallbacks).toContainEqual({ provider: "groq", modelId: "openai/gpt-oss-120b" });
    });
    withEnv({ LLM_PROVIDER: "gemini", LLM_MODEL: "", LLM_FALLBACK_MODELS: "", GEMINI_API_KEY: "g", GROQ_API_KEY: undefined }, () => {
      expect(llmSettings().fallbacks.map((f) => f.provider)).not.toContain("groq");
    });
  });
  it("honours an explicit list and 'none'", () => {
    withEnv({ LLM_PROVIDER: "gemini", LLM_MODEL: "gemini-x", LLM_FALLBACK_MODELS: "gemini-y, groq:openai/gpt-oss-20b", GEMINI_API_KEY: "g", GROQ_API_KEY: "q" }, () => {
      expect(llmSettings().fallbacks).toEqual([{ provider: "gemini", modelId: "gemini-y" }, { provider: "groq", modelId: "openai/gpt-oss-20b" }]);
    });
    withEnv({ LLM_PROVIDER: "gemini", LLM_FALLBACK_MODELS: "none", GEMINI_API_KEY: "g" }, () => expect(llmSettings().fallbacks).toEqual([]));
  });
});
