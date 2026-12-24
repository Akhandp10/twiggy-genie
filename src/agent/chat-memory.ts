// Long chats. The page keeps only its last messages, and the server accepts at most 200 per request, but an
// allergy stated 300 messages ago must still apply. So the chat's allergies (after any confirmed removals)
// are kept apart from the trimmed messages, sent with each turn as chat_allergies, and read back as the
// starting point of chatState. Price caps and diets are for the current order, so they aren't carried.
// Pure: the browser uses this exact code.
import type { UIMessage } from "ai";
import { chatState } from "./limits.js";

/** How many of the latest messages the page sends per turn (the server's limit is 200). */
export const SEND_MAX = 60;

/** The chat's allergies after these messages, starting from what was carried before. */
export function carriedAllergies(messages: UIMessage[], previous: string[]): string[] {
  return chatState(messages, { carried: previous }).limits.allergens ?? [];
}

/** What the page sends for one turn: its latest messages, and every allergy of the chat. */
export function requestPayload(messages: UIMessage[], previous: string[]) {
  return { messages: messages.slice(-SEND_MAX), chat_allergies: carriedAllergies(messages, previous) };
}
