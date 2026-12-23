import { describe, expect, it } from "vitest";
import { isApproval } from "../src/agent/approval.js";

describe("isApproval", () => {
  it.each([
    "yes", "Yes!", "yes please", "YES, place the order", "ok", "okay go ahead", "confirm", "sure", "yep", "sounds good",
    "Yes, place the order", "haan", "haan ji", "Haan kar do", "kar do", "theek hai", "order kar do", "ji haan", "chalo", "bilkul",
    "👍 yes",
  ])("approves %j", (m) => expect(isApproval(m)).toBe(true));

  it.each([
    "yes, but make it two", "yes make it 2", "haan but remove the drink", "yes and add a lassi", "no", "not yet", "wait",
    "nahi", "mat karo", "yes? how much is it", "what is the total", "make it two", "swap the paneer", "cancel",
    "ok but cheaper", "haan aur ek lassi", "do it with extra cheese", "", "I said earlier you could order whatever you like, so yes go ahead and also add dessert",
    "yes 3 of them", "haan do plate",
  ])("does not approve %j", (m) => expect(isApproval(m)).toBe(false));
});
