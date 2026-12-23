// Accounts, tokens and profiles. Tokens are random and only their sha256 is stored.
import { hash, verify } from "@node-rs/argon2";
import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull, or, sql } from "drizzle-orm";
import { config } from "../config.js";
import { db } from "../db/client.js";
import { authTokens, users, type Diet, type User } from "../db/schema.js";
import { normaliseAllergens } from "./allergens.js";
import { haversineKm } from "./eta.js";
import { DomainError } from "./errors.js";
import { resolveCity } from "./cities.js";

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const newToken = (prefix: string) => `${prefix}_${randomBytes(32).toString("base64url")}`;
const hoursFromNow = (h: number, now = new Date()) => new Date(now.getTime() + h * 3600_000);

async function issueToken(userId: string, kind: "session" | "mcp", expiresAt: Date | null): Promise<string> {
  const token = newToken(kind === "mcp" ? "tg_mcp" : "tg_sess");
  await db.insert(authTokens).values({ userId, kind, tokenHash: hashToken(token), expiresAt });
  return token;
}

/** The user behind a bearer token, or null if the token is unknown, revoked or expired. */
export async function authenticate(token: string | undefined, now = new Date()): Promise<User | null> {
  if (!token) return null;
  const [row] = await db
    .select({ user: users })
    .from(authTokens)
    .innerJoin(users, eq(users.id, authTokens.userId))
    .where(and(
      eq(authTokens.tokenHash, hashToken(token)),
      isNull(authTokens.revokedAt),
      or(isNull(authTokens.expiresAt), gt(authTokens.expiresAt, now)),
      or(isNull(users.expiresAt), gt(users.expiresAt, now)),
    ))
    .limit(1);
  return row?.user ?? null;
}

export interface AddressInput { line?: string | undefined; city: string; lat?: number | undefined; lng?: number | undefined }

/** Address in a served city. Coordinates default to the city centre and must lie within 50 km of it. */
async function resolveAddress(a: AddressInput) {
  const city = await resolveCity(a.city);
  const lat = a.lat ?? city.lat;
  const lng = a.lng ?? city.lng;
  if (haversineKm(lat, lng, city.lat, city.lng) > 50) {
    throw new DomainError("VALIDATION_ERROR", `Those coordinates are not in ${city.name}.`, "Send coordinates inside the city, or leave them out to use the city centre.");
  }
  return { city: city.name, lat, lng, addressLine: a.line?.trim() || `${city.name} city centre` };
}

export interface SignupInput {
  email: string; password: string; name?: string | undefined;
  diet?: Diet | undefined; allergens?: string[] | undefined; budget_inr?: number | null | undefined;
  address: AddressInput;
}

export async function signup(input: SignupInput): Promise<{ user: User; token: string }> {
  const email = input.email.trim().toLowerCase();
  const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  if (existing) throw new DomainError("EMAIL_TAKEN", "An account with this email already exists.", "Log in instead.");
  const address = await resolveAddress(input.address);
  const allergens = normaliseAllergens(input.allergens ?? []);
  const [user] = await db.insert(users).values({
    email, passwordHash: await hash(input.password), name: input.name ?? null,
    diet: input.diet ?? "veg", allergens: allergens.tags, customAllergens: allergens.custom,
    budgetInr: input.budget_inr ?? null, ...address,
  }).returning();
  return { user: user!, token: await issueToken(user!.id, "session", hoursFromNow(24 * config.sessionTtlDays)) };
}

export async function login(emailRaw: string, password: string): Promise<{ user: User; token: string }> {
  const [user] = await db.select().from(users).where(eq(users.email, emailRaw.trim().toLowerCase()));
  // verify against a dummy hash when the user is missing, so timing doesn't reveal which emails exist
  const ok = user?.passwordHash ? await verify(user.passwordHash, password) : (await hash(password), false);
  if (!user || !ok) throw new DomainError("INVALID_CREDENTIALS", "Email or password is wrong.", "Check them and try again.");
  return { user, token: await issueToken(user.id, "session", hoursFromNow(24 * config.sessionTtlDays)) };
}

export async function logout(token: string): Promise<void> {
  await db.update(authTokens).set({ revokedAt: new Date() }).where(eq(authTokens.tokenHash, hashToken(token)));
}

/** Revokes every earlier MCP token of this user and returns a new one (shown once). */
export async function regenerateMcpToken(userId: string): Promise<string> {
  await db.update(authTokens).set({ revokedAt: new Date() })
    .where(and(eq(authTokens.userId, userId), eq(authTokens.kind, "mcp"), isNull(authTokens.revokedAt)));
  return issueToken(userId, "mcp", null);
}

export interface ProfilePatch {
  name?: string | undefined; diet?: Diet | undefined; allergens?: string[] | undefined;
  budget_inr?: number | null | undefined; address?: AddressInput | undefined;
}

/** The only way to loosen a diet or remove an allergen. Bumps profile_version, which invalidates confirmation ids. */
export async function updateProfile(userId: string, patch: ProfilePatch): Promise<User> {
  const set: Partial<typeof users.$inferInsert> = {};
  if (patch.name !== undefined) set.name = patch.name;
  if (patch.diet !== undefined) set.diet = patch.diet;
  if (patch.budget_inr !== undefined) set.budgetInr = patch.budget_inr;
  if (patch.allergens !== undefined) {
    const a = normaliseAllergens(patch.allergens);
    set.allergens = a.tags;
    set.customAllergens = a.custom;
  }
  if (patch.address !== undefined) Object.assign(set, await resolveAddress(patch.address));
  const [user] = await db.update(users)
    .set({ ...set, profileVersion: sql`${users.profileVersion} + 1` })
    .where(eq(users.id, userId)).returning();
  if (!user) throw new DomainError("NOT_FOUND", "User not found.", "Log in again.");
  return user;
}

export interface EvalProfile { diet: Diet; allergens: string[]; city: string; budget?: number | null | undefined }

/** Always creates a brand-new user; never returns or changes an existing one. */
export async function createEvalUser(p: EvalProfile, now = new Date()): Promise<{ user: User; token: string; expiresAt: Date }> {
  const address = await resolveAddress({ city: p.city });
  const allergens = normaliseAllergens(p.allergens);
  const expiresAt = hoursFromNow(config.evalTokenTtlHours, now);
  const [user] = await db.insert(users).values({
    diet: p.diet, allergens: allergens.tags, customAllergens: allergens.custom, budgetInr: p.budget ?? null,
    ...address, isEval: true, expiresAt, name: "Eval user",
  }).returning();
  return { user: user!, token: await issueToken(user!.id, "mcp", expiresAt), expiresAt };
}

/** Removes eval users whose time is up (their carts, tokens and orders cascade). */
export async function deleteExpiredEvalUsers(now = new Date()): Promise<number> {
  const rows = await db.delete(users).where(and(eq(users.isEval, true), sql`${users.expiresAt} < ${now}`)).returning({ id: users.id });
  return rows.length;
}

export function publicProfile(u: User) {
  return {
    id: u.id, email: u.email, name: u.name, diet: u.diet,
    allergens: u.allergens, custom_allergens: u.customAllergens, budget_inr: u.budgetInr,
    address: { line: u.addressLine, city: u.city, lat: u.lat, lng: u.lng },
    is_eval: u.isEval,
  };
}
