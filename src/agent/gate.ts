// The confirmation gate: decides, in server code, whether Genie's model may call place_order this turn.
//
// A prompt can only ask a model to wait for "yes". This makes it impossible to skip:
//   1. place_order is unavailable unless a preview is waiting AND the newest user message
//      (which arrived after that preview) clearly approves it;
//   2. the call is pinned to the previewed confirmation_id;
//   3. at most one place_order call per turn, so a model can't read the RECONFIRMATION_REQUIRED
//      total and immediately answer it itself: the user must approve the amount in a new message.
import { eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { genieGates, type GenieGate } from "../db/schema.js";
import { isApproval } from "./approval.js";
import { ERROR_META } from "../mcp/server.js";

export type PlaceAccess =
  | { allowed: false; reason: string }
  | { allowed: true; confirmationId: string; acknowledgeTotal: number | undefined; reason: string };

export function decidePlaceAccess(gate: GenieGate | undefined, latestUserMessage: string): PlaceAccess {
  if (!gate?.confirmationId) return { allowed: false, reason: "No order preview is waiting for approval." };
  if (!isApproval(latestUserMessage)) {
    return { allowed: false, reason: "The user's latest message is not a clear approval of the preview (an edit or question needs a new preview)." };
  }
  if (gate.needsReconfirm && gate.reconfirmAskedAt) {
    return { allowed: true, confirmationId: gate.confirmationId, acknowledgeTotal: gate.totalInr ?? undefined, reason: `The user approved the second confirmation of ₹${gate.totalInr}.` };
  }
  return { allowed: true, confirmationId: gate.confirmationId, acknowledgeTotal: undefined, reason: "The user approved the preview." };
}

export async function loadGate(userId: string): Promise<GenieGate | undefined> {
  const [g] = await db.select().from(genieGates).where(eq(genieGates.userId, userId));
  return g;
}

async function save(userId: string, values: Partial<typeof genieGates.$inferInsert>) {
  await db.insert(genieGates).values({ userId, ...values, updatedAt: new Date() })
    .onConflictDoUpdate({ target: genieGates.userId, set: { ...values, updatedAt: new Date() } });
}

const CLEARED = { confirmationId: null, totalInr: null, needsReconfirm: false, previewedAt: null, reconfirmAskedAt: null };
const CART_EDITS = new Set(["add_to_cart", "update_cart_item", "clear_cart"]);

/** Updates the gate from a tool result Genie just received over MCP. */
export async function recordToolResult(userId: string, tool: string, result: { isError?: boolean; structuredContent?: Record<string, any>; _meta?: Record<string, any> }) {
  const sc = result.structuredContent ?? {};
  const error = result._meta?.[ERROR_META] as { code?: string } | undefined;
  if (tool === "preview_order" && !result.isError) {
    await save(userId, {
      confirmationId: sc.confirmation_id, totalInr: sc.total_inr, needsReconfirm: Boolean(sc.needs_second_approval),
      previewedAt: new Date(), reconfirmAskedAt: null,
    });
  } else if (tool === "place_order") {
    if (result.isError && error?.code === "RECONFIRMATION_REQUIRED") await save(userId, { reconfirmAskedAt: new Date() });
    else await save(userId, CLEARED); // placed, or the id is no longer usable
  } else if (CART_EDITS.has(tool) && !result.isError) {
    await save(userId, CLEARED);
  }
}
