// All tunable numbers live here, read once from the environment.
import "dotenv/config";

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number, got "${raw}"`);
  return n;
}

function numList(name: string, fallback: number[]): number[] {
  const raw = process.env[name];
  if (!raw) return fallback;
  const list = raw.split(",").map((s) => Number(s.trim()));
  if (list.length !== 4 || list.some((n) => !Number.isFinite(n) || n < 0)) {
    throw new Error(`${name} must be 4 comma-separated numbers of seconds`);
  }
  return list;
}

export const config = {
  databaseUrl: process.env.DATABASE_URL ?? "postgres://twiggy:twiggy@localhost:54329/twiggy",
  port: num("PORT", 3000),
  /** Average rider speed used for every travel-time estimate. */
  speedKmph: num("DELIVERY_SPEED_KMPH", 20),
  deliveryFeeInr: num("DELIVERY_FEE_INR", 30),
  gstPercent: num("GST_PERCENT", 5),
  /** Totals strictly above this need a second approval, whatever the budget. */
  highValueLimitInr: num("HIGH_VALUE_LIMIT_INR", 2000),
  confirmationTtlMinutes: num("CONFIRMATION_TTL_MINUTES", 10),
  evalTokenTtlHours: num("EVAL_TOKEN_TTL_HOURS", 24),
  sessionTtlDays: 30,
  /** Seconds after placement at which the order reaches ACCEPTED, PREPARING, OUT_FOR_DELIVERY, DELIVERED. */
  orderScheduleSeconds: numList("ORDER_STATUS_SCHEDULE_SECONDS", [30, 90, 300, 600]),
  evalTokenRateLimitPerMin: num("EVAL_TOKEN_RATE_LIMIT_PER_MIN", 300),
  /** Login attempts per IP and email, and per IP across emails, in 15 minutes. */
  loginRateLimitPer15Min: num("LOGIN_RATE_LIMIT_PER_15MIN", 10),
  loginIpRateLimitPer15Min: num("LOGIN_IP_RATE_LIMIT_PER_15MIN", 100),
  signupRateLimitPerHour: num("SIGNUP_RATE_LIMIT_PER_HOUR", 20),
  /** Genie turns per user per minute. Per user, so an eval run (a fresh user per intent) is never slowed. */
  chatRateLimitPerMin: num("CHAT_RATE_LIMIT_PER_MIN", 20),
};
