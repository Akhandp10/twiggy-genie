// Genie's chat turn. Genie is just another MCP client of Twiggy: every tool call goes over HTTP to
// /mcp with the user's own token, through the same guardrails as Claude Desktop or Cursor.
// The only thing Genie adds is the confirmation gate around place_order (see gate.ts).
import { createMCPClient, type MCPClient } from "@ai-sdk/mcp";
import {
  convertToModelMessages, dynamicTool, isStepCount, jsonSchema, pipeUIMessageStreamToResponse, streamText,
  toUIMessageStream, type LanguageModel, type ToolSet, type UIMessage,
} from "ai";
import type { Response } from "express";
import { now as clockNow } from "../lib/clock.js";
import { isApproval } from "./approval.js";
import { decidePlaceAccess, loadGate, recordToolResult } from "./gate.js";
import { FallbackModel, genieModel, llmSettings } from "./model.js";
import { setChatLimits } from "../domain/cart.js";
import { chatState } from "./limits.js";
import { buildInstructions } from "./policy.js";

export const MAX_STEPS = 8;
const MAX_HISTORY = 24;

type McpResult = { isError?: boolean; content?: { type: string; text?: string }[]; structuredContent?: Record<string, any>; _meta?: Record<string, any> };
const textOf = (r: McpResult) => (r.content ?? []).map((c) => c.text ?? "").join("\n");

export function latestUserText(messages: UIMessage[]): string {
  const last = messages.at(-1);
  if (!last || last.role !== "user") return "";
  return last.parts.map((p) => (p.type === "text" ? p.text : "")).join(" ").trim();
}

/** Friendly messages for model-provider failures (rate limits, timeouts, bad keys). */
export function explainLlmError(error: unknown): string {
  const e = error as { statusCode?: number; name?: string; message?: string; lastError?: { statusCode?: number } };
  const status = e?.statusCode ?? e?.lastError?.statusCode;
  // Daily quotas (Gemini free tier, Groq requests per day), as opposed to per-minute limits.
  if (/per day|daily|\bRPD\b|free_tier_requests|exceeded your current quota/i.test(e?.message ?? "")) {
    return "Genie has used up today's free AI quota on every model it can use. Please try again later; your cart is saved.";
  }
  if (status === 429 || /rate.?limit/i.test(e?.message ?? "")) {
    return "Genie's AI model is busy right now (rate limit). Please wait a minute and try again. Your cart is saved.";
  }
  if (e?.name === "AbortError" || /timeout|timed out/i.test(e?.message ?? "")) {
    return "Genie took too long to answer. Please try again; your cart is saved.";
  }
  if (status === 401 || status === 403) return "Genie's AI model is not configured correctly (API key rejected).";
  return "Genie hit an error talking to its AI model. Please try again.";
}

type Json = Record<string, any>;

/**
 * Lets the model send null for optional fields (OpenAI-style models often do, and providers such as
 * Groq reject the call outright if the schema forbids it). Nulls are dropped again before the MCP call,
 * so the server sees exactly what it would have without them.
 */
export function allowNullOptionals(schema: Json): Json {
  if (schema?.type !== "object" || !schema.properties) return schema;
  const required = new Set<string>(schema.required ?? []);
  const properties = Object.fromEntries(Object.entries(schema.properties as Record<string, Json>).map(([k, v]) => {
    const inner = allowNullOptionals(v);
    if (required.has(k)) return [k, inner];
    if (typeof inner.type === "string") return [k, { ...inner, type: [inner.type, "null"] }];
    return [k, { anyOf: [inner, { type: "null" }] }];
  }));
  return { ...schema, properties };
}
export function dropNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(dropNulls);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== null).map(([k, v]) => [k, dropNulls(v)]));
  }
  return value;
}

export interface ChatOptions {
  /** The user's bearer token, forwarded to /mcp so tools act as this user and nobody else. */
  token: string;
  userId: string;
  messages: UIMessage[];
  mcpUrl: string;
  model?: LanguageModel; // tests inject a scripted model
  /** The chat's "Veg only" toggle: this turn's searches and cart changes are held to a veg diet. */
  vegOnly?: boolean;
  /** Allergies the chat has from messages the page trimmed (chat_allergies). */
  carriedAllergies?: string[];
  /** The cart's "Review & place order" button: this turn starts with a real preview. */
  review?: boolean;
}

/**
 * Genie's limits come from the user's own words (chatState), stored as the chat's limits. A limits argument
 * the model adds to a cart change would be saved as a client limit and outlive the chat ("veg biryani" read
 * as a veg diet), so its diet and budget are dropped. Allergens the model passes are kept: tighter is safe.
 */
export function withoutModelLimits(tool: string, args: Record<string, unknown>): Record<string, unknown> {
  if ((tool !== "add_to_cart" && tool !== "update_cart_item") || !args.limits) return args;
  const { limits, ...others } = args;
  const allergens = (limits as { allergens?: string[] }).allergens;
  return allergens?.length ? { ...others, limits: { allergens } } : others;
}

const ACTS = new Set(["add_to_cart", "update_cart_item", "clear_cart", "preview_order", "place_order", "cancel_order"]);
export const CLOSING_QUESTION = "Which of these should I add to your cart?";

/**
 * Every reply must move things on: act, or ask. If Genie found dishes this turn but its final text neither
 * asks anything nor follows a cart change or preview (eval #27: it listed three options and stopped),
 * a short closing question is added, so the user knows what to do next.
 */
export function ensureNextStep<T extends { type: string }>(): TransformStream<T, T> {
  let found = false;
  let acted = false;
  let lastText = "";
  return new TransformStream<T, T>({
    transform(part, ctl) {
      const p = part as unknown as { type: string; toolName?: string; output?: McpResult; text?: string };
      if (p.type === "tool-result" && p.toolName && !p.output?.isError) {
        if (ACTS.has(p.toolName)) acted = true;
        const sc = p.output?.structuredContent;
        if ((sc?.results as unknown[] | undefined)?.length || (sc?.dishes as unknown[] | undefined)?.length) found = true;
      }
      if (p.type === "start-step") lastText = "";
      if (p.type === "text-delta") lastText += p.text ?? "";
      if (p.type === "finish" && found && !acted && lastText.trim() && !lastText.includes("?")) {
        const id = "genie-next-step";
        for (const extra of [{ type: "text-start", id }, { type: "text-delta", id, text: `\n\n${CLOSING_QUESTION}` }, { type: "text-end", id }]) {
          ctl.enqueue(extra as unknown as T);
        }
      }
      ctl.enqueue(part);
    },
  });
}

/** Builds the tools for one turn: MCP tools, each wrapped so results update the gate. */
async function gatedTools(mcp: MCPClient, userId: string, access: ReturnType<typeof decidePlaceAccess>) {
  const { tools: defs } = await mcp.listTools();
  let placeCalls = 0;
  const tools: ToolSet = {};
  for (const def of defs) {
    tools[def.name] = dynamicTool({
      description: def.description ?? def.name,
      inputSchema: jsonSchema(allowNullOptionals(def.inputSchema as Json) as Parameters<typeof jsonSchema>[0]),
      execute: async (input) => {
        // The chat's limits are already on the cart, so the server applies them to every search and cart change.
        let args = withoutModelLimits(def.name, dropNulls(input ?? {}) as Record<string, unknown>);
        if (def.name === "place_order") {
          if (!access.allowed) return { isError: true, content: [{ type: "text", text: `Not allowed: ${access.reason} Show the preview and wait for the user to confirm.` }] };
          if (placeCalls++ > 0) return { isError: true, content: [{ type: "text", text: "Only one place_order attempt per turn. Ask the user and wait for their reply." }] };
          // Pinned to what the user approved: the previewed id, and the total only after a second approval.
          args = { confirmation_id: access.confirmationId, ...(access.acknowledgeTotal !== undefined ? { acknowledge_total: access.acknowledgeTotal } : {}) };
        }
        const result = (await mcp.callTool({ name: def.name, arguments: args })) as McpResult;
        await recordToolResult(userId, def.name, result);
        return result;
      },
      // The model reads the compact text version; the UI gets the full structured result.
      toModelOutput: ({ output }) => ({ type: "text", value: textOf(output as McpResult) || JSON.stringify(output) }),
    });
  }
  return tools;
}

export async function runGenieTurn(opts: ChatOptions, res: Response): Promise<void> {
  const mcp = await createMCPClient({
    transport: { type: "http", url: opts.mcpUrl, headers: { Authorization: `Bearer ${opts.token}` }, redirect: "error" },
    protocolVersionDiscovery: false,
  });
  try {
    // This chat's limits (what the user said, and the Veg only switch), recomputed from the current chat and
    // stored as the chat's limits before anything else, so the server enforces them on every search and cart
    // change: Genie's, and the web app's + Add and stepper. A new chat, or a withdrawn limit, removes them.
    const chat = chatState(opts.messages, { vegOnly: opts.vegOnly, carried: opts.carriedAllergies });
    await setChatLimits(opts.userId, chat.limits);
    // A "yes" that confirmed removing an allergy answered that question, not an order preview.
    const access = chat.removedNow.length
      ? { allowed: false as const, reason: "The user's latest message confirmed removing an allergy, not the order." }
      : decidePlaceAccess(await loadGate(opts.userId), latestUserText(opts.messages));
    const tools = await gatedTools(mcp, opts.userId, access);
    const [cart, recent] = (await Promise.all([
      mcp.callTool({ name: "view_cart", arguments: {} }),
      mcp.callTool({ name: "list_orders", arguments: {} }), // preference memory: what they ordered before
    ])) as [McpResult, McpResult];
    const history = opts.messages.slice(-MAX_HISTORY);
    // The user said "yes" but no preview is waiting (the model asked "confirm?" without previewing, or
    // the cart changed since): the first step is forced to be preview_order, so they get a real preview
    // card to confirm. Nothing is ordered in this turn.
    const cartHasItems = ((cart.structuredContent?.items as unknown[] | undefined)?.length ?? 0) > 0;
    const forcePreview = !access.allowed && cartHasItems && (opts.review === true || isApproval(latestUserText(opts.messages)));
    const model = opts.model ?? genieModel();
    // The model(s) that actually answered this turn (a fallback may have stepped in).
    const modelLabel = () => (model instanceof FallbackModel && model.used.size ? [...model.used].join("+") : opts.model ? "test-model" : `${llmSettings().provider}:${llmSettings().modelId}`);

    const result = streamText({
      model,
      instructions: buildInstructions({ cartSummary: textOf(cart), recentOrders: textOf(recent), access, now: clockNow(), forcePreview, vegOnly: opts.vegOnly, chat }),
      messages: await convertToModelMessages(history, { tools, ignoreIncompleteToolCalls: true }),
      tools,
      // Hide place_order from the model unless the gate allows it (the wrapper refuses anyway).
      activeTools: Object.keys(tools).filter((n) => n !== "place_order" || access.allowed),
      stopWhen: isStepCount(MAX_STEPS),
      prepareStep: ({ stepNumber }) => (forcePreview && stepNumber === 0
        ? { toolChoice: { type: "tool" as const, toolName: "preview_order" }, activeTools: ["preview_order"] }
        : undefined),
      timeout: { totalMs: 90_000, toolMs: 20_000 },
      maxRetries: 1,
    });
    await pipeUIMessageStreamToResponse({
      response: res,
      stream: toUIMessageStream({
        stream: result.stream.pipeThrough(ensureNextStep()),
        onError: explainLlmError,
        // Token usage and model id travel with the reply, so evals can report cost honestly.
        messageMetadata: ({ part }) => (part.type === "finish"
          ? { model: modelLabel(), inputTokens: part.totalUsage.inputTokens ?? 0, outputTokens: part.totalUsage.outputTokens ?? 0 }
          : undefined),
      }),
    });
  } finally {
    await mcp.close();
  }
}
