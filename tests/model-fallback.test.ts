import { describe, expect, it } from "vitest";
import { APICallError, type LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { simulateReadableStream, streamText } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { FallbackModel, shouldFallBack } from "../src/agent/model.js";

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

  it("uses only the main model when it works", async () => {
    const m = new FallbackModel([answering("main", "ok"), answering("second", "no")]);
    expect(await run(m)).toBe("ok");
    expect([...m.used]).toEqual(["main"]);
  });
});
