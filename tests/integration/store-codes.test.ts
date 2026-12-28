import { describe, it, expect, beforeEach, onTestFinished } from "vitest";
import { asc, eq } from "drizzle-orm";
import { asParent, asStaff, pageOutcome, renderPage, signedOut } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { INSTALLED } from "@/plugins/index";
import { AccessDenied } from "@/lib/guards";
import { auditLog, role, roleAssignment, roleRule, setting, storeBagCode, storeCode, storeItem, storeOption, storeOrder } from "@/lib/db/schema";
import { NO_CODE } from "@/lib/store/code-words";
import { myBag, myOrder } from "@/lib/store/my-store";
import { codesForStaff, type CodeInput } from "@/lib/store/staff-codes";
import { storeWhere } from "@/lib/store/where";
import { clubToday } from "@/lib/settings/club";
import { applyOne } from "@/lib/store/apply";
import { addToBagAction, checkoutAction, putCodeInBagAction, removeCodeAction, setBagQuantityAction } from "@/app/(parent)/store/actions";
import { cancelOrderAction, markPaidAction } from "@/app/staff/(app)/store/actions";
import { changeCodeAction, endCodeAction, makeCodeAction } from "@/app/staff/(app)/store/codes/actions";
import { GET as downloadRoute } from "@/app/staff/(app)/store/orders/download/route";
import BagPage from "@/app/(parent)/store/bag/page";
import StoreOrderPage from "@/app/(parent)/store/orders/[orderId]/page";
import DiscountCodesPage from "@/app/staff/(app)/store/codes/page";
import StoreOrdersPage from "@/app/staff/(app)/store/orders/page";
import StaffLayout from "@/app/staff/(app)/layout";
import { accountingOff, resetDb, seedStaff, untilALockIsAwaited } from "../helpers/db";
import { FAMILY_A, FAMILY_B, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { seedBagCode, seedBagLine, seedStoreCode, seedStoreItem, seedStoreOrder, seedStoreWhere } from "../helpers/store";

/**
 * Discount codes, slice C1 (docs/superpowers/specs/2026-12-22-store-discount-codes-design.md): staff make, change and end
 * a code; a family types it in its bag, sees the total before paying, and checks out at it, free when nothing is left;
 * its uses are counted from the orders, its last one taken once; and no family learns of another's code, nor why its own
 * doesn't work.
 */
type Staff = { id: string; name: string; email: string };
type Fields = CodeInput;
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(asc(auditLog.id));
const orderOf = async (id: string) => (await db.select().from(storeOrder).where(eq(storeOrder.id, id)))[0]!;
const codeOf = async (id: string) => (await db.select().from(storeCode).where(eq(storeCode.id, id)))[0]!;
const bagOf = async (p: SeededParent) => myBag(p.identity.familyId, await storeWhere());
const refused = { ok: false, errors: [NO_CODE] };
const day = (iso: string, days: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

async function staffWith(email: string, ...patterns: string[]): Promise<Staff> {
  const s = await seedStaff({ email, name: email.split("@")[0] });
  const [r] = await db.insert(role).values({ key: `r-${email}`, name: `Role ${email}` }).returning();
  await db.insert(roleRule).values(patterns.map((pattern) => ({ roleId: r!.id, kind: "include" as const, pattern })));
  await db.insert(roleAssignment).values({ roleId: r!.id, staffUserId: s.id });
  return s;
}

let a: SeededParent, b: SeededParent, keeper: Staff;
let hoodie: { itemId: string; optionIds: string[] }, ticket: { itemId: string; optionIds: string[] };

/** Puts pieces of the hoodie ($38.00) or the ticket ($6.00) in a family's bag. */
const inBag = (p: SeededParent, item: { optionIds: string[] }, quantity = 1) => seedBagLine({ familyId: p.identity.familyId, optionId: item.optionIds[0]!, quantity, addedBy: p.identity.parentId });
/** Types a code as this parent. */
const type = async (p: SeededParent, words: string) => { asParent(p.identity); return putCodeInBagAction(words); };
/** Checks out what this parent's bag shows now, and answers the order's id. */
async function checkOut(p: SeededParent): Promise<string> {
  asParent(p.identity);
  const r = await checkoutAction((await bagOf(p)).stamp);
  if (!r.ok) throw new Error(r.errors.join(" "));
  return r.go.split("/").pop()!;
}
const fields = (o: Partial<Fields> = {}): Fields => ({ words: "HOODIE5", kind: "amount", off: "5", itemIds: null, endsOn: "", usesMax: "", onceEach: true, ...o } as Fields);

beforeEach(async () => {
  await resetDb();
  signedOut();
  await accountingOff();
  a = await seedSignedInParent(FAMILY_A);
  b = await seedSignedInParent(FAMILY_B);
  await seedStoreWhere("portal");
  hoodie = await seedStoreItem({ name: "Band hoodie", place: 1, options: [{ name: "Adult M", priceCents: 3800, stock: 10 }] });
  ticket = await seedStoreItem({ name: "Concert ticket", place: 2, options: [{ name: "One seat", priceCents: 600 }] });
  keeper = await staffWith("keeper@club.example", "Store.Codes.ReadWrite", "Store.Orders.ReadWrite");
});

describe("a code in the bag", () => {
  it("takes its money off the bag, the order, the order's page and what staff see and take at the table", async () => {
    asStaff(keeper);
    expect(await makeCodeAction(fields({ itemIds: [hoodie.itemId] }))).toEqual({ ok: true, message: "HOODIE5 is ready to use." });
    await inBag(a, hoodie, 2);
    await inBag(a, ticket);
    asParent(a.identity);
    expect(await renderPage(BagPage)).toContain("Discount code");
    expect(await type(a, " hoodie5 ")).toEqual({ ok: true, message: "HOODIE5 takes $5.00 off." });
    const bag = await bagOf(a);
    expect(bag).toMatchObject({ totalCents: 7700, discount: { words: "HOODIE5", on: ["Band hoodie"], cents: 500 }, takesCode: false, stopped: null });
    const page = await renderPage(BagPage);
    expect(page).toContain("HOODIE5, on Band hoodie");
    expect(page).toContain("−$5.00");
    expect(page).toContain("$77.00");
    expect(page).not.toContain("Use this code");

    const id = await checkOut(a);
    expect(await orderOf(id)).toMatchObject({ state: "table", totalCents: 7700, codeWords: "HOODIE5", discountCents: 500 });
    expect(await db.select().from(storeBagCode)).toEqual([]);
    expect((await audits("store.order.placed"))[0]!.after).toMatchObject({ totalCents: 7700, codeWords: "HOODIE5", discountCents: 500, pay: "table" });
    const order = await renderPage(StoreOrderPage, { params: { orderId: id } });
    expect(order).toContain("HOODIE5, on Band hoodie");
    expect(order).toContain("$77.00");

    asStaff(keeper);
    const orders = await renderPage(StoreOrdersPage, { searchParams: { show: "all" } });
    expect(orders).toContain("HOODIE5, −");
    expect(orders).toContain("$77.00");
    expect(await markPaidAction(id, { amount: "76.99", paidOn: await clubToday(), note: "" })).toMatchObject({ ok: false });
    expect(await markPaidAction(id, { amount: "77.00", paidOn: await clubToday(), note: "" })).toMatchObject({ ok: true });
    const csv = (await (await downloadRoute(new Request("http://localhost/staff/store/orders/download?show=all"))).text()).trim().split(/\r?\n/);
    expect(csv[0]!.replace(/"/g, "")).toMatch(/,Code,Discount,Sales tax,Amount taken,Shipping,Sent on,Email,Sold in$/);
    const ends = csv.slice(1).map((l) => l.replace(/"/g, "").split(",").slice(-8, -4));
    expect(ends).toHaveLength(2);
    // Paid at the booster table: no store service took anything, so neither of its columns is filled, not even with $0.00.
    expect(ends).toEqual([["HOODIE5", "$5.00", "", ""], ["", "", "", ""]]);
  });

  it("gives every code that doesn't work the one answer, and leaves the bag and its code as they were", async () => {
    const today = await clubToday();
    const good = await seedStoreCode({ words: "GOOD" });
    await seedStoreCode({ words: "ENDED", ended: true });
    await seedStoreCode({ words: "PAST", endsOn: day(today, -1) });
    await seedStoreCode({ words: "OTHERITEM", itemIds: [ticket.itemId] });
    const full = await seedStoreCode({ words: "FULL", usesMax: 1 });
    const once = await seedStoreCode({ words: "ONCE", onceEach: true });
    await inBag(b, hoodie); await seedBagCode({ familyId: b.identity.familyId, codeId: full, addedBy: b.identity.parentId }); await checkOut(b);
    await inBag(a, hoodie); await seedBagCode({ familyId: a.identity.familyId, codeId: once, addedBy: a.identity.parentId }); await checkOut(a);
    await inBag(a, hoodie);
    expect((await type(a, "good")).ok).toBe(true);
    for (const words of ["NOSUCH", "ENDED", "PAST", "OTHERITEM", "FULL", "ONCE", "", "x'; --"]) expect(await type(a, words), words).toEqual(refused);
    expect((await db.select().from(storeBagCode)).map((r) => r.codeId)).toEqual([good]);
    expect((await bagOf(a)).totalCents).toBe(3300);
  });

  it("works through the end of its last day", async () => {
    await seedStoreCode({ words: "TODAY", endsOn: await clubToday() });
    await inBag(a, hoodie);
    expect((await type(a, "TODAY")).ok).toBe(true);
  });

  it("limits a person's tries to 10 in 15 minutes, right or wrong, audits the first refusal, and no one else's", async () => {
    await seedStoreCode({ words: "GOOD" });
    await inBag(a, hoodie); await inBag(b, hoodie);
    for (let i = 0; i < 10; i++) expect((await type(a, i % 2 ? "GOOD" : "WRONG")).ok).toBe(i % 2 === 1);
    for (let i = 0; i < 2; i++) expect(await type(a, "GOOD")).toEqual({ ok: false, errors: ["You've tried several codes in a short while. Try again in a few minutes."] });
    expect(await audits("store.code.limited")).toHaveLength(1);
    expect((await type(b, "GOOD")).ok).toBe(true);
  });

  it("is refused at checkout when it ended since the bag was shown, with the new total, and stays in the field as stopped", async () => {
    const id = await seedStoreCode({ words: "HOODIE5" });
    const still = await seedStoreCode({ words: "STILL", itemIds: [ticket.itemId] });
    await inBag(a, hoodie, 2);
    await type(a, "HOODIE5");
    const seen = (await bagOf(a)).stamp;
    asStaff(keeper);
    expect(await endCodeAction(id)).toEqual({ ok: true, message: "HOODIE5 has ended." });
    asParent(a.identity);
    expect(await checkoutAction(seen)).toEqual({ ok: false, errors: ["Your bag changed since you opened it. The total is now $76.00. Check it, then check out again."] });
    expect(await db.select().from(storeOrder)).toEqual([]);
    expect(await bagOf(a)).toMatchObject({ totalCents: 7600, discount: null, takesCode: true, stopped: "HOODIE5" });
    // React's server text escapes the apostrophe.
    expect(await renderPage(BagPage)).toContain(NO_CODE.split("'")[1]!);
    expect(await orderOf(await checkOut(a))).toMatchObject({ totalCents: 7600, codeId: null, codeWords: null, discountCents: null });
    // With no code running there is no field at all.
    asStaff(keeper);
    await endCodeAction(still);
    await inBag(a, hoodie);
    asParent(a.identity);
    expect(await renderPage(BagPage)).not.toContain("Discount code");
  });

  it("is worked out again as the bag changes, and goes with Remove the code and with the bag's last line", async () => {
    await seedStoreCode({ words: "TENTH", percent: 10 });
    const line = await inBag(a, hoodie);
    await type(a, "TENTH");
    expect((await bagOf(a)).totalCents).toBe(3420);
    await setBagQuantityAction(line, 2);
    expect((await bagOf(a)).totalCents).toBe(6840);
    expect(await removeCodeAction()).toEqual({ ok: true, message: "Code removed." });
    expect((await bagOf(a)).totalCents).toBe(7600);
    await type(a, "TENTH");
    await setBagQuantityAction(line, 0);
    expect(await db.select().from(storeBagCode)).toEqual([]);
    expect((await addToBagAction(hoodie.itemId, [{ optionId: hoodie.optionIds[0]!, quantity: 1 }], "family")).ok).toBe(true);
    expect((await bagOf(a)).discount).toBeNull();
  });

  it("makes an order with nothing left to pay ready to pick up at once, its stock taken", async () => {
    await seedStoreCode({ words: "FREE", percent: 100 });
    await inBag(a, hoodie, 2);
    await type(a, "FREE");
    const page = await renderPage(BagPage);
    expect(page).toContain("Place your order");
    expect(page).toContain("nothing to pay.");
    const id = await checkOut(a);
    expect(await orderOf(id)).toMatchObject({ state: "paid", totalCents: 0, discountCents: 7600, paidBy: null, payPlugin: null });
    expect((await orderOf(id)).paidAt).not.toBeNull();
    expect((await db.select().from(storeOption).where(eq(storeOption.id, hoodie.optionIds[0]!)))[0]).toMatchObject({ stock: 8, held: 0 });
    expect((await audits("store.order.placed"))[0]!.after).toMatchObject({ pay: "free", totalCents: 0 });
    expect(await renderPage(StoreOrderPage, { params: { orderId: id } })).toContain("There was nothing to pay. Pick it up at the booster table.");
  });
});

describe("a code's uses", () => {
  it("two families can't both take the last one: the second waits for the first and is told its new total", async () => {
    const codeId = await seedStoreCode({ words: "LAST", usesMax: 1 });
    await inBag(a, hoodie); await inBag(b, hoodie);
    await type(a, "LAST"); await type(b, "LAST");
    const seen = { a: (await bagOf(a)).stamp, b: (await bagOf(b)).stamp };
    let first: Promise<unknown> = Promise.resolve(), second: Promise<unknown> = Promise.resolve();
    // Both checkouts reach the code's row while it is held, so both have passed every check before it.
    await db.transaction(async (tx) => {
      await tx.select().from(storeCode).where(eq(storeCode.id, codeId)).for("update");
      asParent(a.identity); first = checkoutAction(seen.a);
      await untilALockIsAwaited(15_000, 1);
      asParent(b.identity); second = checkoutAction(seen.b);
      await untilALockIsAwaited(15_000, 2);
    });
    const answers = await Promise.all([first, second]) as ({ ok: true } | { ok: false; errors: string[] })[];
    expect(answers.filter((r) => r.ok)).toHaveLength(1);
    expect(answers.find((r) => !r.ok)).toEqual({ ok: false, errors: ["Your bag changed since you opened it. The total is now $38.00. Check it, then check out again."] });
    const orders = await db.select().from(storeOrder);
    expect(orders.map((o) => [o.codeId, o.totalCents])).toEqual([[codeId, 3300]]);
  });

  it("a checkout and staff's writes finish on the one connection they have, so no one waiting for a code can hang the portal", async () => {
    const id = await seedStoreCode({ words: "DATED", endsOn: await clubToday() });
    await inBag(a, hoodie);
    const pool = (db as unknown as { $client: { options: { max: number } } }).$client.options.max;
    let open: () => void = () => {};
    const gate = new Promise<void>((r) => { open = r; });
    let held = 0;
    // Every connection of the pool but one is busy.
    const busy = Array.from({ length: pool - 1 }, () => db.transaction(async (tx) => { await tx.select().from(setting).limit(1); held++; await gate; }));
    try {
      await expect.poll(() => held).toBe(pool - 1);
      expect((await type(a, "DATED")).ok).toBe(true);
      expect((await orderOf(await checkOut(a))).discountCents).toBe(500);
      asStaff(keeper);
      expect((await makeCodeAction(fields({ words: "NEW", itemIds: [hoodie.itemId] }))).ok).toBe(true);
      expect((await changeCodeAction(id, fields({ words: "DATED", onceEach: false, usesMax: "9" }))).ok).toBe(true);
      expect((await endCodeAction(id)).ok).toBe(true);
    } finally { open(); await Promise.all(busy); }
  });

  it("an order closed unpaid gives its use back, to the club and to its family; a refunded one doesn't", async () => {
    await seedStoreCode({ words: "ONE", usesMax: 1, onceEach: true });
    await inBag(a, hoodie);
    await type(a, "ONE");
    const id = await checkOut(a);
    await inBag(b, hoodie);
    expect(await type(b, "ONE")).toEqual(refused);
    asStaff(keeper);
    expect((await cancelOrderAction(id)).ok).toBe(true);
    expect((await codesForStaff()).codes[0]).toMatchObject({ uses: 0, used: true });
    for (const state of ["expired", "cancelled"] as const) {
      await db.update(storeOrder).set({ state, cancelledBy: state === "cancelled" ? keeper.id : null }).where(eq(storeOrder.id, id));
      expect((await type(b, "ONE")).ok, state).toBe(true);
    }
    await db.update(storeOrder).set({ state: "refunded", cancelledBy: null, paidAt: new Date() }).where(eq(storeOrder.id, id));
    expect(await type(b, "ONE")).toEqual(refused);
  });
});

describe("another family's code", () => {
  it("is never seen by a family, nor taken out or spent by it", async () => {
    const codeId = await seedStoreCode({ words: "SECRETB" });
    await inBag(a, hoodie); await inBag(b, hoodie);
    await type(b, "SECRETB");
    asParent(a.identity);
    expect(await bagOf(a)).toMatchObject({ discount: null, stopped: null, totalCents: 3800 });
    expect(await renderPage(BagPage)).not.toContain("SECRETB");
    expect((await removeCodeAction()).ok).toBe(true);
    const mine = await checkOut(a);
    expect((await orderOf(mine)).codeId).toBeNull();
    expect((await db.select().from(storeBagCode)).map((r) => [r.familyId, r.codeId])).toEqual([[b.identity.familyId, codeId]]);
    const theirs = await checkOut(b);
    asParent(a.identity);
    expect(await myOrder(a.identity.familyId, theirs)).toBeNull();
    expect(await pageOutcome(StoreOrderPage, { params: { orderId: theirs } })).toEqual({ notFound: true });
  });

  it("the actions refuse anything the page doesn't send", async () => {
    asParent(a.identity);
    for (const bad of [null, 5, {}, ["GOOD"], "x".repeat(101)]) expect((await putCodeInBagAction(bad as string)).ok).toBe(false);
    expect(await db.select().from(storeBagCode)).toEqual([]);
  });
});

describe("staff's codes", () => {
  beforeEach(() => asStaff(keeper));

  it("are checked field by field", async () => {
    const errors = async (o: Partial<Fields>) => { const r = await makeCodeAction(fields(o)); return r.ok ? [] : r.errors; };
    expect(await errors({ words: "a b" })).toEqual(["Enter a code of 3 to 20 letters, numbers and dashes."]);
    expect(await errors({ off: "1000.01" })).toEqual(["Enter the amount in dollars and cents, such as 5 or 5.00, up to $1,000."]);
    expect(await errors({ kind: "percent", off: "101" })).toEqual(["Enter the percentage as a whole number from 1 to 100."]);
    expect(await errors({ itemIds: [] })).toEqual(["Tick at least one item, or choose The whole bag."]);
    expect(await errors({ endsOn: day(await clubToday(), -1) })).toEqual(["The last day can't be before today."]);
    expect(await errors({ endsOn: "2026-02-30" })).toEqual(["Enter the last day as a day on the calendar, or leave it empty."]);
    expect(await errors({ usesMax: "0" })).toEqual(["Enter the uses in all as a whole number of 1 or more, or leave it empty."]);
    const hidden = await seedStoreItem({ name: "Hidden", shown: false, options: [{ name: "One", priceCents: 100 }] });
    expect(await errors({ itemIds: [hidden.itemId] })).toEqual(["One of those items isn't in the store any more. Reload the page."]);
    for (const bad of [null, {}, { ...fields(), kind: "bogo" }, { ...fields(), itemIds: ["nope"] }, { ...fields(), onceEach: "yes" }]) expect((await makeCodeAction(bad as Fields)).ok).toBe(false);
    expect(await db.select().from(storeCode)).toEqual([]);
    expect(await audits("store.code.made")).toEqual([]);
  });

  it("can't share a running code's word, whatever its capitals; an ended or a past code's word can be used again", async () => {
    expect((await makeCodeAction(fields())).ok).toBe(true);
    const taken = { ok: false, errors: ["A code with that word is running already. End it first, or choose another word."] };
    expect(await makeCodeAction(fields({ words: "Hoodie5" }))).toEqual(taken);
    const [first] = await db.select().from(storeCode);
    await endCodeAction(first!.id);
    expect((await makeCodeAction(fields({ words: "Hoodie5" }))).ok).toBe(true);
    const [second] = (await db.select().from(storeCode)).filter((c) => c.id !== first!.id);
    await db.update(storeCode).set({ endsOn: day(await clubToday(), -2) }).where(eq(storeCode.id, second!.id));
    expect((await makeCodeAction(fields())).ok).toBe(true);
    expect((await codeOf(second!.id)).endedAt).not.toBeNull();
    expect((await audits("store.code.ended")).map((r) => [r.targetId, (r.after as { why: string }).why])).toEqual([[first!.id, "by_staff"], [second!.id, "past_its_last_day"]]);
    const { codes } = await codesForStaff();
    expect(codes.map((c) => c.running)).toEqual([true, false, false]);
    expect(codes.find((c) => c.id === second!.id)!.endsOn).toBe(day(await clubToday(), -2));
    const other = await makeCodeAction(fields({ words: "OTHER" }));
    expect(other.ok).toBe(true);
    const o = (await db.select().from(storeCode)).find((c) => c.words === "OTHER")!;
    expect(await changeCodeAction(o.id, fields({ words: "HOODIE5" }))).toEqual(taken);
  });

  it("two changed to the same word at once: one is saved and the other told the word is taken", async () => {
    const one = await seedStoreCode({ words: "ONE" }), two = await seedStoreCode({ words: "TWO" });
    const both = await Promise.all([changeCodeAction(one, fields({ words: "SAME" })), changeCodeAction(two, fields({ words: "SAME" }))]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(both.find((r) => !r.ok)).toEqual({ ok: false, errors: ["A code with that word is running already. End it first, or choose another word."] });
  });

  it("change in every way until an order has one, then only in their last day and limit, each audited", async () => {
    await makeCodeAction(fields());
    const id = (await db.select().from(storeCode))[0]!.id;
    expect(await changeCodeAction(id, fields({ words: "HOODIE10", kind: "percent", off: "10", itemIds: [hoodie.itemId] }))).toEqual({ ok: true, message: "HOODIE10 is saved." });
    expect(await codeOf(id)).toMatchObject({ words: "HOODIE10", kind: "percent", percent: 10, amountCents: null, chosenItems: true });
    const [row] = await audits("store.code.changed");
    expect(row).toMatchObject({ actorId: keeper.id, permission: "Store.Codes.ReadWrite", targetId: id, before: { code: "HOODIE5", amountCents: 500, items: "all" }, after: { code: "HOODIE10", percent: 10, items: [hoodie.itemId] } });
    await inBag(a, hoodie); await type(a, "HOODIE10"); await checkOut(a);
    await inBag(b, hoodie); await type(b, "HOODIE10"); await checkOut(b);
    asStaff(keeper);
    const kept = fields({ words: "HOODIE10", kind: "percent", off: "10", itemIds: [hoodie.itemId] });
    for (const part of [{ words: "HOODIE11" }, { off: "11" }, { kind: "amount", off: "10" }, { itemIds: null }, { itemIds: [hoodie.itemId, ticket.itemId] }, { onceEach: false }] as Partial<Fields>[]) {
      expect(await changeCodeAction(id, { ...kept, ...part } as Fields)).toEqual({ ok: false, errors: ["An order has this code now, so only its last day and its limit can change. Reload the page."] });
    }
    expect(await changeCodeAction(id, { ...kept, usesMax: "1" } as Fields)).toEqual({ ok: false, errors: ["2 orders have used it already. Enter 2 or more."] });
    const ends = day(await clubToday(), 3);
    expect((await changeCodeAction(id, { ...kept, usesMax: "2", endsOn: ends } as Fields)).ok).toBe(true);
    expect(await codeOf(id)).toMatchObject({ usesMax: 2, endsOn: ends, percent: 10 });
    // An item since hidden stays the code's, so its limit can still change.
    await db.update(storeItem).set({ shown: false }).where(eq(storeItem.id, hoodie.itemId));
    expect((await changeCodeAction(id, { ...kept, usesMax: "5" } as Fields)).ok).toBe(true);
    expect(await renderPage(DiscountCodesPage)).toContain("None of its items are in the store");
    await endCodeAction(id);
    expect(await changeCodeAction(id, { ...kept, usesMax: "9" } as Fields)).toEqual({ ok: false, errors: ["That code has ended. Reload the page."] });
    expect(await endCodeAction(id)).toEqual({ ok: false, errors: ["That code has ended. Reload the page."] });
  });

  it("are listed with their uses, end and state, naming no family", async () => {
    expect(await renderPage(DiscountCodesPage)).toContain("No codes yet.");
    await seedStoreCode({ words: "WINTER", percent: 10, usesMax: 50 });
    await seedStoreCode({ words: "OLDCODE", itemIds: [ticket.itemId], ended: true });
    await inBag(a, hoodie); await type(a, "WINTER"); await checkOut(a);
    asStaff(keeper);
    const page = await renderPage(DiscountCodesPage);
    for (const words of ["WINTER", "10%", "The whole bag", "1 of 50", "When you end it", "Running", "OLDCODE", "Concert ticket", "Ended"]) expect(page).toContain(words);
    expect(page).not.toContain(a.identity.email);
  });

  it("need their own permission", async () => {
    asStaff(await staffWith("orders@club.example", "Store.Orders.ReadWrite", "Store.Items.ReadWrite"));
    await expect(makeCodeAction(fields())).rejects.toBeInstanceOf(AccessDenied);
    await expect(changeCodeAction(hoodie.itemId, fields())).rejects.toBeInstanceOf(AccessDenied);
    await expect(endCodeAction(hoodie.itemId)).rejects.toBeInstanceOf(AccessDenied);
    expect(await pageOutcome(DiscountCodesPage)).toEqual({ redirect: "/refused" });
  });
});

describe("a store paid another way", () => {
  /** Every installed store takes codes, so one that can't is a real one with the word taken from it. */
  const noCodes = (key: string) => {
    const checkout = INSTALLED.find((p) => p.key === key)!.slots["store.checkout"]! as { takesCodes?: true };
    const had = checkout.takesCodes;
    delete checkout.takesCodes;
    onTestFinished(() => { checkout.takesCodes = had; });
  };
  it.each(["square", "stripe"])("one that can't take codes (%s without its word for it): no Discount codes page or menu entry, no field, and no discount, and a code can't be made", async (where) => {
    noCodes(where);
    const entry = async () => (await renderPage(StaffLayout)).includes("/staff/store/codes");
    await seedStoreCode({ words: "HOODIE5" });
    await inBag(a, hoodie);
    await type(a, "HOODIE5");
    asStaff(keeper);
    expect(await entry()).toBe(true);
    // The store there, or the portal's again. Its catalog has the same item, so the bag's line stands and only the code is in question.
    const store = async (at: string) => {
      const on = at === "portal" ? [] : [at];
      await db.insert(setting).values({ key: "plugins.on", value: on }).onConflictDoUpdate({ target: setting.key, set: { value: on } });
      await seedStoreWhere(at);
      await db.update(storeItem).set({ source: at, sourceId: at === "portal" ? null : "ITEM1" }).where(eq(storeItem.id, hoodie.itemId));
    };
    await store(where);
    expect(await entry()).toBe(false);
    expect(await pageOutcome(DiscountCodesPage)).toEqual({ notFound: true });
    expect(await makeCodeAction(fields({ words: "NEW" }))).toEqual({ ok: false, errors: ["The club's store doesn't take discount codes now. Reload the page."] });
    asParent(a.identity);
    expect(await bagOf(a)).toMatchObject({ discount: null, takesCode: false, stopped: null, totalCents: 3800 });
    expect((await putCodeInBagAction("HOODIE5")).ok).toBe(false);
    // The code still lies with the bag, and a checkout takes nothing off for it.
    await store("portal");
    const seen = (await bagOf(a)).stamp;
    await store(where);
    expect(await checkoutAction(seen)).toMatchObject({ ok: false });
    expect(await db.select().from(storeOrder)).toEqual([]);
  });
});

/**
 * These orders are written straight to the table, to try each answer a service may give. The same through a real checkout
 * on Square is in store-codes-services.test.ts.
 */
describe("an order with both a discount code and sales tax", () => {
  const now = new Date();
  /** Two hoodies ($76.00) less HOODIE5's $5.00, waiting for Square: $71.00. */
  const waiting = async () => {
    const id = await seedStoreOrder({ familyId: a.identity.familyId, placedBy: a.identity.parentId, state: "waiting", payPlugin: "square", providerRef: "SQBOTH",
      code: { id: await seedStoreCode({ words: "HOODIE5", itemIds: [hoodie.itemId] }), words: "HOODIE5", cents: 500 },
      lines: [1, 2].map(() => ({ optionId: hoodie.optionIds[0]!, itemName: "Band hoodie", optionName: "Adult M", quantity: 1, priceCents: 3800, forName: "Test" })) });
    expect((await orderOf(id)).totalCents).toBe(7100);
    return id;
  };
  const familyPage = async (id: string) => { asParent(a.identity); return renderPage(StoreOrderPage, { params: { orderId: id } }); };
  const staffPage = async () => { asStaff(keeper); return renderPage(StoreOrdersPage, { searchParams: { show: "all" } }); };
  const csvEnds = async () => {
    asStaff(keeper);
    const text = await (await downloadRoute(new Request("http://localhost/staff/store/orders/download?show=all"))).text();
    return text.trim().split(/\r?\n/).slice(1).map((l) => l.replace(/"/g, "").split(",").slice(-8, -4));
  };

  it("paid in full with the tax added: the family, staff and the download each show the discount, the tax and what was taken", async () => {
    const id = await waiting();
    expect(await applyOne(id, { state: "paid", paidCents: 7668, taxCents: 568 }, now)).toBe(true);
    expect(await orderOf(id)).toMatchObject({ state: "paid", totalCents: 7100, discountCents: 500, takenCents: 7668, taxCents: 568 });

    const page = await familyPage(id);
    const at = ["HOODIE5, on Band hoodie", "−$5.00", "Sales tax", "$5.68", "Total paid", "$76.68"].map((w) => page.indexOf(w));
    expect(at.every((n) => n >= 0), at.join()).toBe(true);
    expect(at).toEqual([...at].sort((x, y) => x - y));
    expect(page).not.toContain("$71.00");

    const orders = await staffPage();
    const seen = ["$76.68", "HOODIE5, −", "$5.68"].map((w) => orders.indexOf(w));
    expect(seen.every((n) => n >= 0), seen.join()).toBe(true);
    expect(seen).toEqual([...seen].sort((x, y) => x - y));
    expect(await csvEnds()).toEqual([["HOODIE5", "$5.00", "$5.68", "$76.68"], ["", "", "", ""]]);
  });

  it("paid exactly its discounted total, the tax already in the prices: paid, and the tax is said to be in it", async () => {
    const id = await waiting();
    expect(await applyOne(id, { state: "paid", paidCents: 7100, taxCents: 541 }, now)).toBe(true);
    expect(await orderOf(id)).toMatchObject({ state: "paid", takenCents: 7100, taxCents: 541 });
    const page = await familyPage(id);
    expect(page).toContain("−$5.00");
    expect(page).toContain("$71.00");
    expect(page).toMatch(/Includes (<!-- -->)?\$5\.41(<!-- -->)? sales tax/);
  });

  it("a cent short of its discounted total: never paid, its hold kept, nothing kept as taken, and why in the audit log", async () => {
    const id = await waiting();
    expect(await applyOne(id, { state: "paid", paidCents: 7099, taxCents: 541 }, now)).toBe(false);
    expect(await orderOf(id)).toMatchObject({ state: "waiting", takenCents: null, taxCents: null, paidAt: null });
    expect((await audits("store.order.paid_short"))[0]!.after).toMatchObject({ paidCents: 7099, totalCents: 7100 });
    const page = await familyPage(id);
    expect(page).toContain("−$5.00");
    expect(page).not.toContain("Total paid");
    expect(await csvEnds()).toEqual([["HOODIE5", "$5.00", "", ""], ["", "", "", ""]]);
  });

  it("a free order reads Total, with no word of tax, and leaves both of the download's tax cells empty", async () => {
    await seedStoreCode({ words: "ALLOFIT", percent: 100 });
    await inBag(a, ticket);
    await type(a, "ALLOFIT");
    const page = await familyPage(await checkOut(a));
    expect(page).toContain(">Total<");
    expect(page).not.toMatch(/sales tax|Total paid|before tax/i);
    expect(await csvEnds()).toEqual([["ALLOFIT", "$6.00", "", ""]]);
  });
});
