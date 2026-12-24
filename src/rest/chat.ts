// POST /api/chat: one Genie turn, streamed to the browser.
import { Router } from "express";
import type { UIMessage } from "ai";
import { z } from "zod";
import { runGenieTurn } from "../agent/genie.js";
import { llmSettings } from "../agent/model.js";
import { DomainError } from "../domain/errors.js";
import { bearer, requireUser, userOf } from "./auth.js";
import { chatLimit } from "./rate-limits.js";

export const chatRouter = Router();

const ChatBody = z.object({
  messages: z.array(z.object({ id: z.string(), role: z.enum(["user", "assistant", "system"]), parts: z.array(z.any()) }).passthrough()).min(1).max(200),
  prefs: z.object({ veg_only: z.boolean().optional() }).optional(),
  review: z.boolean().optional(),
  // The chat's allergies from messages the page no longer sends (src/agent/chat-memory.ts). They can only add.
  chat_allergies: z.array(z.string().min(1).max(40)).max(30).optional(),
}).passthrough();

chatRouter.post("/chat", requireUser, chatLimit, async (req, res) => {
  const { messages, prefs, review, chat_allergies } = ChatBody.parse(req.body);
  const settings = llmSettings();
  if (!settings.apiKey && !res.locals.testModel) {
    throw new DomainError("LLM_NOT_CONFIGURED", `Genie is not configured: set ${settings.keyVar} on the server.`, "Ask the operator to configure an LLM API key.");
  }
  // Always call our own /mcp on this server's socket, never a host taken from the request.
  const mcpUrl = `http://127.0.0.1:${req.socket.localPort}/mcp`;
  await runGenieTurn({ token: bearer(req)!, userId: userOf(res).id, messages: messages as unknown as UIMessage[], mcpUrl, model: res.locals.testModel, vegOnly: prefs?.veg_only === true, review, carriedAllergies: chat_allergies }, res);
});
