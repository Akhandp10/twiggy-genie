// Rate limits for the endpoints worth abusing: password guessing (login), account spam (signup) and
// LLM cost (Genie chat). /mcp is deliberately not limited here: outside assistants make many quick tool
// calls, and every call is already bound to one user's token and checked by the domain rules.
import type { Request, Response } from "express";
import { ipKeyGenerator, rateLimit, type Options } from "express-rate-limit";
import { config } from "../config.js";

function limiter(windowMs: number, limit: number, what: string, key?: Options["keyGenerator"]) {
  return rateLimit({
    windowMs, limit, standardHeaders: "draft-8", legacyHeaders: false,
    ...(key ? { keyGenerator: key } : {}),
    handler: (_req: Request, res: Response, _next, options) => {
      const seconds = Math.ceil(options.windowMs / 1000);
      res.setHeader("Retry-After", String(seconds));
      res.status(429).json({ error: {
        code: "RATE_LIMITED", message: `Too many ${what}. Please wait a little and try again.`,
        next_step: `Wait up to ${seconds} seconds before trying again.`, details: { retry_after_seconds: seconds },
      } });
    },
  });
}

const ip = (req: Request) => ipKeyGenerator(req.ip ?? "unknown");
const email = (req: Request) => String((req.body as { email?: unknown } | undefined)?.email ?? "").trim().toLowerCase();

/** Per IP across all emails (one machine trying many accounts), then per IP + email (one account). */
export const loginLimits = [
  limiter(15 * 60_000, config.loginIpRateLimitPer15Min, "login attempts from this network", ip),
  limiter(15 * 60_000, config.loginRateLimitPer15Min, "login attempts for this account", (req) => `${ip(req)}|${email(req)}`),
];
export const signupLimit = limiter(60 * 60_000, config.signupRateLimitPerHour, "sign-ups from this network", ip);
/** Keyed by the signed-in user, so it runs after requireUser. */
export const chatLimit = limiter(60_000, config.chatRateLimitPerMin, "messages to Genie", (_req, res) => `user:${(res.locals.user as { id: string }).id}`);
