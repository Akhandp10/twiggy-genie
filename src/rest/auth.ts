import type { NextFunction, Request, Response } from "express";
import type { User } from "../db/schema.js";
import { DomainError } from "../domain/errors.js";
import { authenticate } from "../domain/users.js";

export function bearer(req: Request): string | undefined {
  const h = req.header("authorization");
  const m = h ? /^Bearer\s+(\S+)$/i.exec(h) : null;
  return m?.[1];
}

/** Puts the authenticated user on res.locals.user, or answers 401. */
export async function requireUser(req: Request, res: Response, next: NextFunction) {
  const user = await authenticate(bearer(req));
  if (!user) {
    return next(new DomainError("UNAUTHORIZED", "Missing, invalid or expired token.", "Send Authorization: Bearer <token>. Get one by logging in or from POST /api/eval/token."));
  }
  res.locals.user = user;
  next();
}

export const userOf = (res: Response): User => res.locals.user as User;
