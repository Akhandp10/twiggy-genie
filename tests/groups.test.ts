// Group orders: each dish is checked against the people it is for; the host previews and places.
import { beforeAll, describe, expect, it } from "vitest";
import { addToCart, viewCart } from "../src/domain/cart.js";
import { placeOrder, previewOrder } from "../src/domain/checkout.js";
import { addGroupItem, createGroup, groupView, joinGroup, removeGroupItem } from "../src/domain/groups.js";
import { orderView } from "../src/domain/orders.js";
import { updateProfile } from "../src/domain/users.js";
import { ensureFixtures, expectCode, FX, makeUser, NOON, reloadUser } from "./helpers.js";

beforeAll(ensureFixtures);

async function group(hostDiet: "veg" | "nonveg" = "veg") {
  const host = await makeUser({ diet: hostDiet });
  const g = await createGroup(host, { restaurant_id: FX.restaurant }, NOON);
  return { host, code: g.code };
}

describe("group orders", () => {
  it("a friend's chicken is fine for a veg host: each line is checked against who it is for", async () => {
    const { host, code } = await group("veg");
    const friend = await makeUser({ diet: "nonveg" });
    await joinGroup(friend, code, NOON);
    const v = await addGroupItem(friend, code, { dish_id: FX.chicken }, NOON);
    expect(v.cart.items).toEqual([expect.objectContaining({ dish_id: FX.chicken, mine: true })]);
    await addToCart(host, { dish_id: FX.cheap }, NOON);
    // ...but the veg host still can't add chicken for themselves
    await expectCode(addToCart(host, { dish_id: FX.chicken }, NOON), "DIET_CONFLICT");

    const p = await previewOrder(host, {}, NOON);
    const o = await placeOrder(host, { confirmation_id: p.confirmation_id }, NOON);
    expect((await orderView(host.id, o.order_id, NOON)).items.map((i) => i.dish_id).sort()).toEqual([FX.cheap, FX.chicken].sort());
    await expectCode(groupView(friend, code, NOON), "GROUP_CLOSED"); // closed once ordered
  });

  it("a member's allergy blocks their dish, and a dish shared with them", async () => {
    const { host, code } = await group("nonveg");
    const friend = await makeUser({ allergens: ["peanuts"] });
    await joinGroup(friend, code, NOON);
    const e = await expectCode(addGroupItem(friend, code, { dish_id: FX.peanutDish }, NOON), "ALLERGEN_CONFLICT");
    expect(e.message).toMatch(/^For /);
    await addToCart(host, { dish_id: FX.peanutDish }, NOON); // fine for the host
    await expectCode(addGroupItem(friend, code, { dish_id: FX.peanutDish }, NOON), "ALLERGEN_CONFLICT"); // can't share it
    expect((await groupView(friend, code, NOON)).dishes.some((d) => d.dish_id === FX.peanutDish)).toBe(false); // hidden from their menu
  });

  it("a member's new allergy after the preview makes it stale, and view_cart flags it", async () => {
    const { host, code } = await group("nonveg");
    const friend = await makeUser();
    await joinGroup(friend, code, NOON);
    await addGroupItem(friend, code, { dish_id: FX.eggDish }, NOON);
    const p = await previewOrder(host, {}, NOON);
    await updateProfile(friend.id, { allergens: ["egg"] });
    await expectCode(placeOrder(await reloadUser(host.id), { confirmation_id: p.confirmation_id }, NOON), "ALLERGEN_CONFLICT");
    expect((await viewCart(host, NOON)).issues[0]?.message).toMatch(/^For /);
  });

  it("a member adding after the preview invalidates it (the host must re-approve)", async () => {
    const { host, code } = await group("nonveg");
    const friend = await makeUser();
    await joinGroup(friend, code, NOON);
    await addToCart(host, { dish_id: FX.cheap }, NOON);
    const p = await previewOrder(host, {}, NOON);
    await addGroupItem(friend, code, { dish_id: FX.r2000 }, NOON);
    await expectCode(placeOrder(host, { confirmation_id: p.confirmation_id }, NOON), "CONFIRMATION_STALE");
  });

  it("only members see the group; members can't touch others' dishes; wrong restaurant is refused", async () => {
    const { host, code } = await group("nonveg");
    const stranger = await makeUser();
    await expectCode(groupView(stranger, code, NOON), "GROUP_NOT_MEMBER");
    await expectCode(addGroupItem(stranger, code, { dish_id: FX.cheap }, NOON), "GROUP_NOT_MEMBER");
    const friend = await makeUser();
    await joinGroup(friend, code, NOON);
    await addToCart(host, { dish_id: FX.cheap }, NOON);
    await expectCode(removeGroupItem(friend, code, FX.cheap, NOON), "CART_ITEM_NOT_FOUND");
    await addGroupItem(friend, code, { dish_id: FX.cheap }, NOON); // now shared
    await expectCode(removeGroupItem(friend, code, FX.cheap, NOON), "GROUP_ITEM_SHARED");
    await expectCode(addGroupItem(friend, code, { dish_id: "D0001" }, NOON), "GROUP_WRONG_RESTAURANT");
    await expectCode(joinGroup(friend, "nope", NOON), "GROUP_NOT_FOUND");
  });

  it("a member can remove a dish only they added", async () => {
    const { code } = await group("nonveg");
    const friend = await makeUser();
    await joinGroup(friend, code, NOON);
    await addGroupItem(friend, code, { dish_id: FX.cheap, quantity: 2 }, NOON);
    expect((await removeGroupItem(friend, code, FX.cheap, NOON)).cart.items).toEqual([]);
  });
});
