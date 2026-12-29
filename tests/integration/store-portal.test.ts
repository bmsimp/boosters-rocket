import { describe, it, expect, beforeEach } from "vitest";
import { and, asc, eq, isNull } from "drizzle-orm";
import { asParent, asStaff, pageOutcome, renderPage, signedOut } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { env } from "@/env";
import { AccessDenied } from "@/lib/guards";
import { auditLog, role, roleAssignment, roleRule, setting, storeItem, storeOption, storeOrder, storePhoto } from "@/lib/db/schema";
import { checkPhoto } from "@/lib/store/photos";
import { saveItem, type ItemInput } from "@/lib/store/catalog";
import { cancelAtTable, markPaidAtTable, undoPaidAtTable } from "@/lib/store/table";
import { myBag, myOrder } from "@/lib/store/my-store";
import { setStoreWhere } from "@/lib/store/staff";
import { storeWhere } from "@/lib/store/where";
import { clubToday } from "@/lib/settings/club";
import { cancelOrderAction, markPaidAction, markPickedUpAction, saveItemAction, showItemsAction, undoPaidAction, undoPickedUpAction } from "@/app/staff/(app)/store/actions";
import { addToBagAction, checkoutAction } from "@/app/(parent)/store/actions";
import { POST as uploadRoute } from "@/app/staff/(app)/store/photos/route";
import { GET as staffPhotoRoute } from "@/app/staff/(app)/store/photos/[id]/route";
import { GET as parentPhotoRoute } from "@/app/(parent)/store/photos/[id]/route";
import { GET as downloadRoute } from "@/app/staff/(app)/store/orders/download/route";
import StoreOrderPage from "@/app/(parent)/store/orders/[orderId]/page";
import StoreItemPage from "@/app/(parent)/store/[itemId]/page";
import StoreItemsPage from "@/app/staff/(app)/store/items/page";
import StoreOrdersPage from "@/app/staff/(app)/store/orders/page";
import RosterEntryPage from "@/app/staff/(app)/roster/[id]/page";
import { menuIn } from "../helpers/menu";
import { accountingOff, resetDb, seedStaff, untilALockIsAwaited } from "../helpers/db";
import { FAMILY_A, FAMILY_B, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { seedStoreItem, seedStoreOrder, seedStoreWhere } from "../helpers/store";
import { jpegWithExif, shirtPng } from "../e2e/store-photo";

/**
 * The portal's own store with pay at the booster table, slice C2 (docs/superpowers/specs/2026-11-29-store-plugin-design.md):
 * staff add and change items with a photo, sizes, prices and stock; a family orders to pay at the table; staff mark it
 * paid by hand or cancel it, each audited; a family's staff page shows its orders; Download orders. A family never sees
 * another's order, nor the note staff wrote on its own.
 */
type Staff = { id: string; name: string; email: string };
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(asc(auditLog.id));
const optionsOf = (itemId: string) => db.select().from(storeOption).where(eq(storeOption.itemId, itemId)).orderBy(asc(storeOption.place));
const orderOf = async (id: string) => (await db.select().from(storeOrder).where(eq(storeOrder.id, id)))[0]!;
const op = (s: Staff, permission: string) => ({ actor: { door: "staff" as const, id: s.id, label: s.email }, ip: null, permission });
const PNG = shirtPng({ width: 40, height: 30 });

async function staffWith(email: string, ...patterns: string[]): Promise<Staff> {
  const s = await seedStaff({ email, name: email.split("@")[0] });
  const [r] = await db.insert(role).values({ key: `r-${email}`, name: `Role ${email}` }).returning();
  await db.insert(roleRule).values(patterns.map((pattern) => ({ roleId: r!.id, kind: "include" as const, pattern })));
  await db.insert(roleAssignment).values({ roleId: r!.id, staffUserId: s.id });
  return s;
}

/** The request Add an item's photo field sends: the photo's bytes alone, from the portal's own page. */
function uploadRequest(bytes: Uint8Array, o: { origin?: string | null; length?: string | null } = {}): Request {
  const headers = new Headers({ "content-type": "application/octet-stream" });
  const origin = o.origin === undefined ? new URL(env.APP_URL).origin : o.origin;
  if (origin !== null) headers.set("origin", origin);
  const length = o.length === undefined ? String(bytes.byteLength) : o.length;
  if (length !== null) headers.set("content-length", length);
  return new Request("http://localhost/staff/store/photos", { method: "POST", headers, body: bytes as Uint8Array<ArrayBuffer>, duplex: "half" } as RequestInit);
}
async function upload(bytes: Uint8Array, o: { origin?: string | null; length?: string | null } = {}) {
  const res = await uploadRoute(uploadRequest(bytes, o));
  return { status: res.status, body: await res.json() as { ok: true; photo: { id: string } } | { ok: false; errors: string[] } };
}
const uploaded = async (bytes: Uint8Array = PNG) => { const r = await upload(bytes); if (!r.body.ok) throw new Error(r.body.errors.join(" ")); return r.body.photo.id; };
const staffPhoto = (id: string) => staffPhotoRoute(new Request(`http://localhost/staff/store/photos/${id}`), { params: Promise.resolve({ id }) });
const parentPhoto = (id: string) => parentPhotoRoute(new Request(`http://localhost/store/photos/${id}`), { params: Promise.resolve({ id }) });

const shirtInput = (photo: string | null): ItemInput => ({ name: "Marching band T-shirt", description: "Navy cotton.\nRuns true to size.", photo,
  sizes: [{ id: null, name: "Youth M", price: "18", stock: "5", stockWas: null }, { id: null, name: "Adult L", price: "$20.00", stock: "", stockWas: null }] });

let a: SeededParent, b: SeededParent, keeper: Staff;

beforeEach(async () => {
  await resetDb();
  signedOut();
  await accountingOff();
  a = await seedSignedInParent(FAMILY_A);
  b = await seedSignedInParent(FAMILY_B);
  await seedStoreWhere("portal");
  keeper = await staffWith("keeper@club.example", "Store.Items.ReadWrite", "Store.Orders.ReadWrite", "Roster.Read");
});

describe("a photo's bytes", () => {
  it("keeps a JPEG without its EXIF and comments, and a PNG without its text", () => {
    const jpeg = checkPhoto(jpegWithExif("GPS 40.7128 N 74.0060 W"));
    expect(jpeg.ok).toBe(true);
    const kept = Buffer.from((jpeg as { bytes: Uint8Array }).bytes).toString("latin1");
    expect(kept).not.toContain("GPS");
    expect(kept).not.toContain("Exif");
    expect(kept).toContain("JFIF");
    expect(kept.endsWith("\xff\xd9")).toBe(true);
    const png = checkPhoto(shirtPng({ width: 4, height: 3, text: "Taken at 12 Elm Street" }));
    expect(png).toMatchObject({ ok: true, type: "png" });
    expect(Buffer.from((png as { bytes: Uint8Array }).bytes).toString("latin1")).not.toContain("Elm Street");
  });

  it("keeps nothing a phone appends after the picture's end, nor its index of further pictures, nor a PNG chunk it doesn't draw", () => {
    const main = Buffer.from(jpegWithExif("Main camera"));
    const app2 = (id: string) => { const body = Buffer.from(`${id}payload`, "latin1"); const len = Buffer.alloc(2); len.writeUInt16BE(body.length + 2); return Buffer.concat([Buffer.from([0xff, 0xe2]), len, body]); };
    // The main picture with an ICC profile and an MPF index, then a depth map with its own EXIF after the end.
    const withIndex = Buffer.concat([main.subarray(0, 2), app2("ICC_PROFILE\u0000"), app2("MPF\u0000"), main.subarray(2), Buffer.from(jpegWithExif("GPS of the depth map"))]);
    const r = checkPhoto(new Uint8Array(withIndex));
    expect(r.ok).toBe(true);
    const kept = Buffer.from((r as { bytes: Uint8Array }).bytes).toString("latin1");
    expect(kept).toContain("ICC_PROFILE");
    expect(kept).not.toContain("MPF");
    expect(kept).not.toContain("GPS");
    expect(kept.indexOf("\xff\xd9")).toBe(kept.length - 2);
    const png = Buffer.from(shirtPng({ width: 4, height: 3 }));
    const crafted = Buffer.concat([png.subarray(0, 33), Buffer.from([0, 0, 0, 5]), Buffer.from("caBXAlice", "latin1"), Buffer.from([0, 0, 0, 0]), png.subarray(33)]);
    const p = checkPhoto(new Uint8Array(crafted));
    expect(p.ok).toBe(true);
    expect(Buffer.from((p as { bytes: Uint8Array }).bytes).toString("latin1")).not.toContain("Alice");
  });

  it("refuses what isn't a whole JPEG or PNG", () => {
    for (const bad of [Buffer.from("GIF89a"), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), PNG.subarray(0, PNG.length - 12), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16])]) {
      expect(checkPhoto(new Uint8Array(bad)).ok).toBe(false);
    }
    expect(checkPhoto(new Uint8Array(0))).toEqual({ ok: false, error: "That photo is empty." });
  });
});

describe("a new club with no accounting sells a T-shirt at the booster table", () => {
  it("staff add it with a photo, show it; a family orders it; staff mark it paid by hand; the family never sees the note", async () => {
    asStaff(keeper);
    const photo = await uploaded();
    const saved = await saveItemAction(null, shirtInput(photo));
    expect(saved).toMatchObject({ ok: true, message: "Added. It's hidden until you show it to families." });
    const itemId = (saved as { itemId: string }).itemId;
    const [item] = await db.select().from(storeItem).where(eq(storeItem.id, itemId));
    expect(item).toMatchObject({ source: "portal", sourceId: null, shown: false, photoId: photo, description: "Navy cotton.\nRuns true to size." });
    expect((await db.select().from(storePhoto).where(eq(storePhoto.id, photo)))[0]!.heldBy).toBeNull();
    const sizes = await optionsOf(itemId);
    expect(sizes.map((s) => [s.name, s.priceCents, s.stock])).toEqual([["Youth M", 1800, 5], ["Adult L", 2000, null]]);
    expect((await audits("store.item.saved")).map((r) => r.targetId)).toEqual([itemId]);
    expect((await audits("store.photo.upload")).map((r) => r.targetId)).toEqual([photo]);

    // Hidden, so a family can't open it nor its photo, yet.
    asParent(a.identity);
    expect(await pageOutcome(StoreItemPage, { params: { itemId } })).toEqual({ notFound: true });
    expect((await parentPhoto(photo)).status).toBe(404);
    asStaff(keeper);
    expect(await showItemsAction([itemId])).toMatchObject({ ok: true });

    asParent(a.identity);
    const page = await renderPage(StoreItemPage, { params: { itemId } });
    expect(page).toContain(`/store/photos/${photo}`);
    const served = await parentPhoto(photo);
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("image/png");
    expect(served.headers.get("cache-control")).toBe("no-store");
    expect(served.headers.get("x-content-type-options")).toBe("nosniff");

    expect((await addToBagAction(itemId, [{ optionId: sizes[0]!.id, quantity: 2 }], "family")).ok).toBe(true);
    const placed = await checkoutAction((await myBag(a.identity.familyId, await storeWhere())).stamp);
    expect(placed.ok).toBe(true);
    const orderId = (placed as { go: string }).go.split("/").pop()!;
    expect(await orderOf(orderId)).toMatchObject({ state: "table", familyId: a.identity.familyId, totalCents: 3600, payPlugin: null });
    expect((await optionsOf(itemId))[0]).toMatchObject({ stock: 5, held: 2 });

    asStaff(keeper);
    const today = await clubToday();
    expect(await markPaidAction(orderId, { amount: "36.00", paidOn: today, note: "Paid cash to Pat at the table" })).toEqual({ ok: true, message: "Marked paid. The family sees it as ready to pick up." });
    expect(await orderOf(orderId)).toMatchObject({ state: "paid", paidBy: keeper.id, paidCents: 3600, paidOn: today, staffNote: "Paid cash to Pat at the table" });
    expect((await optionsOf(itemId))[0]).toMatchObject({ stock: 3, held: 0 });
    const [row] = await audits("store.order.paid_by_hand");
    expect(row).toMatchObject({ targetId: orderId, actorId: keeper.id, permission: "Store.Orders.ReadWrite" });
    expect(row!.after).toMatchObject({ state: "paid", amountCents: 3600, paidOn: today, family: String(a.identity.familyId) });

    // The family reads it ready to pick up, and never the note; family B can't open it at all.
    asParent(a.identity);
    const mine = await renderPage(StoreOrderPage, { params: { orderId } });
    expect(mine).toContain("Ready to pick up");
    expect(mine).not.toContain("Paid cash to Pat");
    expect(JSON.stringify(await myOrder(a.identity.familyId, orderId))).not.toContain("Paid cash to Pat");
    asParent(b.identity);
    expect(await pageOutcome(StoreOrderPage, { params: { orderId } })).toEqual({ notFound: true });
    expect(await myOrder(b.identity.familyId, orderId)).toBeNull();
  });
});

describe("paying at the booster table", () => {
  let shirt: { itemId: string; optionIds: string[] }, table: string;
  beforeEach(async () => {
    shirt = await seedStoreItem({ name: "Band T-shirt", options: [{ name: "Youth M", priceCents: 1800, stock: 5, held: 2 }] });
    table = await seedStoreOrder({ familyId: a.identity.familyId, placedBy: a.identity.parentId, state: "table",
      lines: [{ optionId: shirt.optionIds[0]!, itemName: "Band T-shirt", optionName: "Youth M", quantity: 2, priceCents: 1800, forName: "The family" }] });
  });

  it("refuses an amount under the total, a day still to come and a note too long, changing nothing", async () => {
    const today = await clubToday();
    expect(await markPaidAtTable(table, { amount: "35.99", paidOn: today, note: "" }, keeper.id, op(keeper, "Store.Orders.ReadWrite")))
      .toEqual({ ok: false, errors: ["That's less than the order's total of $36.00. Mark it paid once it's paid in full."] });
    expect(await markPaidAtTable(table, { amount: "36", paidOn: "2999-01-01", note: "" }, keeper.id, op(keeper, "Store.Orders.ReadWrite")))
      .toEqual({ ok: false, errors: ["The date it was paid can't be in the future."] });
    expect(await markPaidAtTable(table, { amount: "36", paidOn: today, note: "x".repeat(501) }, keeper.id, op(keeper, "Store.Orders.ReadWrite")))
      .toEqual({ ok: false, errors: ["The note is too long (500 characters at most)."] });
    expect(await markPaidAtTable(table, { amount: "lots", paidOn: today, note: "" }, keeper.id, op(keeper, "Store.Orders.ReadWrite"))).toMatchObject({ ok: false });
    expect(await markPaidAtTable(table, { amount: "36", paidOn: "2001-01-01", note: "" }, keeper.id, op(keeper, "Store.Orders.ReadWrite")))
      .toEqual({ ok: false, errors: ["The date it was paid can't be before the order was placed."] });
    expect(await orderOf(table)).toMatchObject({ state: "table", paidBy: null, staffNote: null });
    expect(await audits("store.order.paid_by_hand")).toEqual([]);
  });

  it("marks only an order waiting at the table: never one paid, waiting on a store service, or marked twice", async () => {
    const paid = await seedStoreOrder({ familyId: b.identity.familyId, placedBy: b.identity.parentId,
      lines: [{ optionId: shirt.optionIds[0]!, itemName: "Band T-shirt", optionName: "Youth M", quantity: 1, priceCents: 1800, forName: "The family" }] });
    const waiting = await seedStoreOrder({ familyId: b.identity.familyId, placedBy: b.identity.parentId, state: "waiting", payPlugin: "teststore", providerRef: "r1",
      lines: [{ optionId: shirt.optionIds[0]!, itemName: "Band T-shirt", optionName: "Youth M", quantity: 1, priceCents: 1800, forName: "The family" }] });
    const today = await clubToday();
    const refused = { ok: false, errors: ["That order isn't waiting to be paid at the booster table any more. Reload the page."] };
    for (const id of [paid, waiting]) {
      expect(await markPaidAtTable(id, { amount: "18", paidOn: today, note: "" }, keeper.id, op(keeper, "Store.Orders.ReadWrite"))).toEqual(refused);
      expect(await cancelAtTable(id, keeper.id, op(keeper, "Store.Orders.ReadWrite"))).toEqual(refused);
    }
    expect((await markPaidAtTable(table, { amount: "36", paidOn: today, note: "Paid\u0000 by\u202e check" }, keeper.id, op(keeper, "Store.Orders.ReadWrite"))).ok).toBe(true);
    expect((await orderOf(table)).staffNote).toBe("Paid by check");
    expect(await markPaidAtTable(table, { amount: "36", paidOn: today, note: "" }, keeper.id, op(keeper, "Store.Orders.ReadWrite"))).toEqual(refused);
    expect(await cancelAtTable(table, keeper.id, op(keeper, "Store.Orders.ReadWrite"))).toEqual(refused);
    expect((await audits("store.order.paid_by_hand")).length).toBe(1);
  });

  describe("undoing a mark", () => {
    const ORDERS = "Store.Orders.ReadWrite";
    const NOT_BY_HAND = { ok: false, errors: ["Only an order marked paid by hand can be undone here. Reload the page."] };
    const line = (n: number, quantity: number) => ({ optionId: shirt.optionIds[n]!, itemName: "Band T-shirt", optionName: ["Youth M", "Adult L"][n]!, quantity, priceCents: 1800, forName: "The family" });
    const stocks = async () => (await optionsOf(shirt.itemId)).map((o) => ({ stock: o.stock, held: o.held }));
    const mark = async (id = table, amount = "90") => markPaidAtTable(id, { amount, paidOn: await clubToday(), note: "Paid by grandparent" }, keeper.id, op(keeper, ORDERS));
    /** The order without the time of its last change, which every write moves. */
    const asKept = async (id: string) => { return { ...(await orderOf(id)), updatedAt: null }; };

    beforeEach(async () => {
      // A counted size on two lines, and one whose stock isn't counted.
      shirt = await seedStoreItem({ name: "Band T-shirt", options: [{ name: "Youth M", priceCents: 1800, stock: 5, held: 3 }, { name: "Adult L", priceCents: 1800, stock: null, held: 2 }] });
      table = await seedStoreOrder({ familyId: a.identity.familyId, placedBy: a.identity.parentId, state: "table", lines: [line(0, 2), line(1, 2), line(0, 1)] });
    });

    it("undoes a mark: the order, its stock and its hold are as before it, audited with the mark; the family reads it to pay, with no note", async () => {
      const before = { order: await asKept(table), stocks: await stocks() };
      expect((await mark()).ok).toBe(true);
      expect(await stocks()).toEqual([{ stock: 2, held: 0 }, { stock: null, held: 0 }]);
      const marked = await orderOf(table);
      asStaff(keeper);
      expect(await undoPaidAction(table)).toEqual({ ok: true, message: "Payment undone. The order is waiting to be paid at the booster table again." });
      expect({ order: await asKept(table), stocks: await stocks() }).toEqual(before);
      const [row] = await audits("store.order.unmarked_paid");
      expect(row).toMatchObject({ targetType: "store_order", targetId: table, actorId: keeper.id, permission: ORDERS });
      expect(row!.before).toEqual({ state: "paid", amountCents: 9000, paidOn: marked.paidOn, markedAt: marked.paidAt!.toISOString(), markedBy: keeper.id, note: "Paid by grandparent" });
      expect(row!.after).toEqual({ state: "table", family: String(a.identity.familyId) });
      asParent(a.identity);
      const html = await renderPage(StoreOrderPage, { params: { orderId: table } });
      expect(html).toContain("Pay at the booster table");
      expect(html).not.toContain("Ready to pick up");
      expect(html).not.toContain("Paid by grandparent");
    });

    it("lets the order be marked paid again, or cancelled, after", async () => {
      await mark();
      expect((await undoPaidAtTable(table, op(keeper, ORDERS))).ok).toBe(true);
      expect((await mark(table, "95")).ok).toBe(true);
      expect(await orderOf(table)).toMatchObject({ state: "paid", paidCents: 9500 });
      expect(await stocks()).toEqual([{ stock: 2, held: 0 }, { stock: null, held: 0 }]);
      expect((await undoPaidAtTable(table, op(keeper, ORDERS))).ok).toBe(true);
      expect((await cancelAtTable(table, keeper.id, op(keeper, ORDERS))).ok).toBe(true);
      expect(await stocks()).toEqual([{ stock: 5, held: 0 }, { stock: null, held: 0 }]);
    });

    it("changes the order and its stock once for two presses at once", async () => {
      await mark();
      let presses!: Promise<Awaited<ReturnType<typeof undoPaidAtTable>>[]>;
      await db.transaction(async (tx) => {
        // Both are made to wait on the order, so they truly meet.
        await tx.select().from(storeOrder).where(eq(storeOrder.id, table)).for("update");
        presses = Promise.all([undoPaidAtTable(table, op(keeper, ORDERS)), undoPaidAtTable(table, op(keeper, ORDERS))]);
        await untilALockIsAwaited(15_000, 2);
      });
      const answers = await presses;
      expect(answers.filter((r) => r.ok).length).toBe(1);
      expect(answers.find((r) => !r.ok)).toEqual(NOT_BY_HAND);
      expect(await stocks()).toEqual([{ stock: 5, held: 3 }, { stock: null, held: 2 }]);
      expect((await audits("store.order.unmarked_paid")).length).toBe(1);
    });

    it("refuses an order picked up, until that is undone", async () => {
      await mark();
      asStaff(keeper);
      await markPickedUpAction([table]);
      const before = { order: await orderOf(table), stocks: await stocks() };
      expect(await undoPaidAction(table)).toEqual({ ok: false, errors: ["That order is picked up. Undo picked up first, then undo the payment."] });
      expect({ order: await orderOf(table), stocks: await stocks() }).toEqual(before);
      expect(await undoPickedUpAction(table)).toEqual({ ok: true, message: "No longer marked picked up." });
      expect(await orderOf(table)).toMatchObject({ state: "paid", pickedUpAt: null, pickedUpBy: null });
      expect((await audits("store.order.pickup_undone")).map((r) => r.targetId)).toEqual([table]);
      expect((await undoPaidAction(table)).ok).toBe(true);
    });

    it("refuses an order paid through a store service or the books, a refunded one, one still to pay, and one that isn't there", async () => {
      const ids = [table, crypto.randomUUID()];
      for (const payPlugin of ["square", "stripe", "quickbooks"]) {
        ids.push(await seedStoreOrder({ familyId: b.identity.familyId, placedBy: b.identity.parentId, payPlugin, providerRef: `ref-${payPlugin}`, lines: [line(0, 1)] }));
      }
      const refunded = await seedStoreOrder({ familyId: b.identity.familyId, placedBy: b.identity.parentId, state: "table", lines: [line(1, 1)] });
      await mark(refunded, "18");
      await db.update(storeOrder).set({ state: "refunded", closedAt: new Date() }).where(eq(storeOrder.id, refunded));
      ids.push(refunded);
      const all = () => db.select().from(storeOrder).orderBy(asc(storeOrder.id));
      const before = { orders: await all(), stocks: await stocks() };
      for (const id of ids) expect(await undoPaidAtTable(id, op(keeper, ORDERS))).toEqual(NOT_BY_HAND);
      expect({ orders: await all(), stocks: await stocks() }).toEqual(before);
      expect(await audits("store.order.unmarked_paid")).toEqual([]);
    });

    it("refuses one whose store has moved, and draws no button for it; a store that moves as it is pressed moves first", async () => {
      await mark();
      const before = { order: await orderOf(table), stocks: await stocks() };
      const moved = { ok: false, errors: ["The club's store has moved since this order was placed, so its payment can't be undone."] };
      let press!: ReturnType<typeof undoPaidAtTable>;
      await db.transaction(async (tx) => {
        await tx.update(setting).set({ value: { where: "none" } }).where(eq(setting.key, "store.where"));
        press = undoPaidAtTable(table, op(keeper, ORDERS));
        await untilALockIsAwaited();
      });
      expect(await press).toEqual(moved);
      expect(await undoPaidAtTable(table, op(keeper, ORDERS))).toEqual(moved);
      expect({ order: await orderOf(table), stocks: await stocks() }).toEqual(before);
      asStaff(keeper);
      expect(await renderPage(StoreOrdersPage, { searchParams: {} })).not.toContain("Undo this payment");
    });

    it("keeps the store where it is once the order is open again", async () => {
      await mark();
      await undoPaidAtTable(table, op(keeper, ORDERS));
      expect(await setStoreWhere("none", op(keeper, "Settings.Store.ReadWrite"))).toMatchObject({ ok: false });
      expect((await storeWhere()).kind).toBe("portal");
    });

    it("refuses staff who may only see orders, and what no page sends", async () => {
      await mark();
      asStaff(await staffWith("reader@club.example", "Store.Orders.Read", "Store.Items.ReadWrite"));
      await expect(undoPaidAction(table)).rejects.toBeInstanceOf(AccessDenied);
      expect(await renderPage(StoreOrdersPage, { searchParams: {} })).not.toContain("Undo this payment");
      asStaff(keeper);
      expect(await undoPaidAction(42)).toEqual({ ok: false, errors: ["That didn't go through. Reload the page and try again."] });
      expect((await orderOf(table)).state).toBe("paid");
    });

    it("Store orders draws it on an order marked by hand, not on one picked up or paid another way", async () => {
      await seedStoreOrder({ familyId: b.identity.familyId, placedBy: b.identity.parentId, payPlugin: "square", providerRef: "r2", lines: [line(0, 1)] });
      asStaff(keeper);
      const drawn = async (show?: string) => menuIn(await renderPage(StoreOrdersPage, { searchParams: show ? { show } : {} })).filter((words) => words === "Undo this payment").length;
      expect(await drawn()).toBe(0);
      await mark();
      expect(await drawn()).toBe(1);
      expect(await drawn("all")).toBe(1);
      await markPickedUpAction([table]);
      expect(await drawn("picked")).toBe(0);
    });
  });

  it("cancels one, giving its stock back, audited; the family reads it cancelled", async () => {
    asStaff(keeper);
    expect(await cancelOrderAction(table)).toEqual({ ok: true, message: "Cancelled. Its items are back in the store." });
    expect(await orderOf(table)).toMatchObject({ state: "cancelled", cancelledBy: keeper.id, paidAt: null });
    expect((await optionsOf(shirt.itemId))[0]).toMatchObject({ stock: 5, held: 0 });
    const [row] = await audits("store.order.cancelled");
    expect(row).toMatchObject({ targetId: table, actorId: keeper.id });
    expect(row!.after).toMatchObject({ why: "by_staff" });
    asParent(a.identity);
    expect(await renderPage(StoreOrderPage, { params: { orderId: table } })).toContain("Cancelled");
  });

  it("refuses staff who may only see orders, and what no page sends", async () => {
    const reader = await staffWith("reader@club.example", "Store.Orders.Read", "Store.Items.ReadWrite");
    asStaff(reader);
    await expect(markPaidAction(table, { amount: "36", paidOn: await clubToday(), note: "" })).rejects.toBeInstanceOf(AccessDenied);
    await expect(cancelOrderAction(table)).rejects.toBeInstanceOf(AccessDenied);
    asStaff(keeper);
    const refused = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
    expect(await markPaidAction("not-an-id", { amount: "36", paidOn: "2026-01-01", note: "" })).toEqual(refused);
    expect(await markPaidAction(table, { amount: "36", paidOn: "2026-01-01", note: "", family: String(b.identity.familyId) })).toEqual(refused);
    expect(await markPaidAction(table, "36")).toEqual(refused);
    expect(await cancelOrderAction(42)).toEqual(refused);
    expect((await orderOf(table)).state).toBe("table");
  });

  it("Store orders draws Mark paid and Cancel this order on the table's row, for staff who may change orders", async () => {
    asStaff(keeper);
    const html = await renderPage(StoreOrdersPage, { searchParams: { show: "waiting" } });
    expect(html).toContain("Mark paid");
    expect(html).toContain("Cancel this order");
    expect(html).toContain("Mark this order paid");
    expect(html).toContain("/staff/store/orders/download?show=waiting");
    const reader = await staffWith("reader2@club.example", "Store.Orders.Read");
    asStaff(reader);
    const read = await renderPage(StoreOrdersPage, { searchParams: { show: "waiting" } });
    expect(read).not.toContain("Cancel this order");
    expect(read).not.toContain("Mark this order paid");
  });
});

describe("changing an item", () => {
  let itemId: string;
  beforeEach(async () => {
    const r = await saveItem(null, shirtInput(null), keeper.id, op(keeper, "Store.Items.ReadWrite"));
    itemId = (r as { itemId: string }).itemId;
  });
  const sizesInput = async () => (await optionsOf(itemId)).filter((s) => s.goneAt === null)
    .map((s) => ({ id: s.id, name: s.name, price: (s.priceCents / 100).toFixed(2), stock: s.stock === null ? "" : String(s.stock), stockWas: s.stock === null ? "" : String(s.stock) }));

  it("renames, reprices, adds a size and stops selling one, which is kept for the orders that name it", async () => {
    const [youth, adult] = await sizesInput();
    const r = await saveItem(itemId, { name: "Band tee", description: "", photo: null,
      sizes: [{ ...adult!, price: "22" }, { id: null, name: "Adult XL", price: "22", stock: "3", stockWas: null }] }, keeper.id, op(keeper, "Store.Items.ReadWrite"));
    expect(r).toMatchObject({ ok: true, message: "Saved. Families see the change at once." });
    const all = await optionsOf(itemId);
    expect(all.filter((s) => s.goneAt === null).map((s) => [s.name, s.priceCents, s.stock])).toEqual([["Adult L", 2200, null], ["Adult XL", 2200, 3]]);
    expect(all.find((s) => s.id === youth!.id)!.goneAt).not.toBeNull();
    const [, row] = await audits("store.item.saved");
    expect(row!.before).toMatchObject({ name: "Marching band T-shirt" });
    expect(row!.after).toMatchObject({ name: "Band tee", sizes: [{ name: "Adult L", priceCents: 2200 }, { name: "Adult XL", priceCents: 2200, stock: 3 }] });
  });

  it("never undoes a sale: a stock count that moved since the form opened refuses a change to it, and is kept when left as shown", async () => {
    const sizes = await sizesInput();
    await db.update(storeOption).set({ stock: 3 }).where(eq(storeOption.id, sizes[0]!.id)); // two were paid for meanwhile
    expect(await saveItem(itemId, { name: "Marching band T-shirt", description: "", photo: null, sizes: [{ ...sizes[0]!, stock: "10" }, sizes[1]!] }, keeper.id, op(keeper, "Store.Items.ReadWrite")))
      .toEqual({ ok: false, errors: ["The stock of Youth M changed since you opened this, as an order came in. Close this and open it again."] });
    expect((await saveItem(itemId, { name: "Marching band T-shirt", description: "", photo: null, sizes: [{ ...sizes[0]!, price: "19" }, sizes[1]!] }, keeper.id, op(keeper, "Store.Items.ReadWrite"))).ok).toBe(true);
    expect((await optionsOf(itemId))[0]).toMatchObject({ stock: 3, priceCents: 1900 });
  });

  it("refuses sizes it can't keep, and an item of another store", async () => {
    const sizes = await sizesInput();
    const save = (input: Partial<ItemInput>) => saveItem(itemId, { name: "Tee", description: "", photo: null, sizes, ...input }, keeper.id, op(keeper, "Store.Items.ReadWrite"));
    expect(await save({ sizes: [] })).toMatchObject({ ok: false });
    expect(await save({ name: "  " })).toEqual({ ok: false, errors: ["Give the item a name."] });
    expect(await save({ sizes: [{ ...sizes[0]!, name: "Adult L" }, sizes[1]!] })).toEqual({ ok: false, errors: ['Two sizes are named "Adult L". Give each its own name.'] });
    expect(await save({ sizes: [{ ...sizes[0]!, price: "0" }] })).toMatchObject({ ok: false });
    expect(await save({ sizes: [{ ...sizes[0]!, stock: "-1" }] })).toMatchObject({ ok: false });
    const square = await seedStoreItem({ name: "Square hat", source: "square", options: [{ name: "One size", priceCents: 1000 }] });
    expect(await saveItem(square.itemId, shirtInput(null), keeper.id, op(keeper, "Store.Items.ReadWrite"))).toEqual({ ok: false, errors: ["That item isn't in the store any more. Reload the page."] });
    const otherItem = await seedStoreItem({ name: "Cap", options: [{ name: "One size", priceCents: 1000 }] });
    const capSize = (await optionsOf(otherItem.itemId))[0]!;
    expect(await save({ sizes: [{ id: capSize.id, name: "One size", price: "10", stock: "", stockWas: "" }] }))
      .toEqual({ ok: false, errors: ["One size isn't one of this item's sizes any more. Close this and open it again."] });
    await seedStoreWhere("none");
    expect(await saveItem(null, shirtInput(null), keeper.id, op(keeper, "Store.Items.ReadWrite"))).toEqual({ ok: false, errors: ["Items are added here only while the club's store is the portal's own."] });
  });

  it("takes only a photo this staff member's form holds; a replaced photo is deleted", async () => {
    const other = await staffWith("other@club.example", "Store.Items.ReadWrite");
    asStaff(other);
    const theirs = await uploaded();
    asStaff(keeper);
    const sizes = await sizesInput();
    expect(await saveItem(itemId, { name: "Tee", description: "", photo: theirs, sizes }, keeper.id, op(keeper, "Store.Items.ReadWrite")))
      .toEqual({ ok: false, errors: ["That photo isn't waiting to be saved any more. Add it again."] });
    expect((await staffPhoto(theirs)).status).toBe(404); // another's held photo isn't served to this staff member
    const first = await uploaded();
    expect((await staffPhoto(first)).status).toBe(200);
    expect((await saveItem(itemId, { name: "Tee", description: "", photo: first, sizes }, keeper.id, op(keeper, "Store.Items.ReadWrite"))).ok).toBe(true);
    // Shown on an item now: any staff member who may change items sees it.
    asStaff(other);
    expect((await staffPhoto(first)).status).toBe(200);
    asStaff(keeper);
    const second = await uploaded();
    expect((await saveItem(itemId, { name: "Tee", description: "", photo: second, sizes }, keeper.id, op(keeper, "Store.Items.ReadWrite"))).ok).toBe(true);
    expect(await db.select().from(storePhoto).where(eq(storePhoto.id, first))).toEqual([]);
    // A photo one item shows can't be taken by another.
    const cap = await saveItem(null, { ...shirtInput(second), name: "Cap" }, keeper.id, op(keeper, "Store.Items.ReadWrite"));
    expect(cap).toEqual({ ok: false, errors: ["That photo isn't waiting to be saved any more. Add it again."] });
    expect((await saveItem(itemId, { name: "Tee", description: "", photo: null, sizes }, keeper.id, op(keeper, "Store.Items.ReadWrite"))).ok).toBe(true);
    expect(await db.select().from(storePhoto).where(eq(storePhoto.id, second))).toEqual([]);
  });

  it("Store items draws Add an item and each row's Change, with the portal's store", async () => {
    asStaff(keeper);
    const html = await renderPage(StoreItemsPage, {});
    expect(html).toContain("Add an item");
    expect(html).toContain("Change this item<span class=\"visually-hidden\">: Marching band T-shirt</span>");
    await expect(saveItemAction(null, { ...shirtInput(null), extra: 1 })).resolves.toEqual({ ok: false, errors: ["That didn't go through. Reload the page and try again."] });
    const reader = await staffWith("reader@club.example", "Store.Orders.Read");
    asStaff(reader);
    await expect(saveItemAction(null, shirtInput(null))).rejects.toBeInstanceOf(AccessDenied);
  });
});

describe("the photo routes", () => {
  it("the upload: the permission, the portal's own page, the size before the bytes, and ten held at most", async () => {
    const reader = await staffWith("reader@club.example", "Store.Orders.Read");
    signedOut();
    expect((await upload(PNG)).status).toBe(403);
    asStaff(reader);
    expect((await upload(PNG)).status).toBe(403);
    expect((await audits("access.refused")).length).toBe(1);
    asStaff(keeper);
    expect((await upload(PNG, { origin: "https://elsewhere.example" })).status).toBe(403);
    expect((await upload(PNG, { length: null })).status).toBe(411);
    expect((await upload(PNG, { length: String(6 * 1024 * 1024) })).status).toBe(413);
    expect(await upload(new Uint8Array(Buffer.from("GIF89a....")))).toMatchObject({ status: 400, body: { ok: false } });
    for (let i = 0; i < 10; i++) await uploaded();
    expect(await upload(PNG)).toMatchObject({ status: 400, body: { ok: false, errors: ["You have 10 photos waiting to be saved with an item. Save an item, or try again tomorrow."] } });
    expect(await db.select().from(storePhoto).where(isNull(storePhoto.heldBy))).toEqual([]);
  });

  it("the parent's: a session first, then only a shown item's photo", async () => {
    asStaff(keeper);
    const held = await uploaded();
    const shown = await uploaded();
    const hidden = await uploaded();
    await saveItem(null, shirtInput(shown), keeper.id, op(keeper, "Store.Items.ReadWrite"));
    await db.update(storeItem).set({ shown: true }).where(eq(storeItem.photoId, shown));
    await saveItem(null, { ...shirtInput(hidden), name: "Hidden mug" }, keeper.id, op(keeper, "Store.Items.ReadWrite"));
    // A staff session alone is no parent's: the same 404.
    expect((await parentPhoto(shown)).status).toBe(404);
    signedOut();
    expect((await parentPhoto(shown)).status).toBe(404);
    asParent(b.identity);
    expect((await parentPhoto(shown)).status).toBe(200);
    for (const id of [held, hidden, "not-an-id", "00000000-0000-4000-8000-000000000000"]) expect((await parentPhoto(id)).status).toBe(404);
    await seedStoreWhere("none");
    expect((await parentPhoto(shown)).status).toBe(404);
  });
});

describe("a family's staff page and Download orders", () => {
  let order: string;
  beforeEach(async () => {
    const shirt = await seedStoreItem({ name: "=HYPERLINK(\"http://evil.example\")", options: [{ name: "One size", priceCents: 1800 }] });
    order = await seedStoreOrder({ familyId: a.identity.familyId, placedBy: a.identity.parentId, staffNote: "Paid in dimes",
      lines: [{ optionId: shirt.optionIds[0]!, itemName: "=HYPERLINK(\"http://evil.example\")", optionName: "One size", quantity: 1, priceCents: 1800, forName: "The family" }] });
  });

  it("a family's page shows its own orders with the staff note, the read audited; another family's page shows none of them", async () => {
    asStaff(keeper);
    const html = await renderPage(RosterEntryPage, { params: { id: String(a.identity.familyId) } });
    expect(html).toContain("Store orders");
    expect(html).toContain("Paid in dimes");
    const [row] = await audits("store.orders.family.read");
    expect(row).toMatchObject({ targetType: "family", targetId: String(a.identity.familyId), permission: "Store.Orders.Read" });
    const other = await renderPage(RosterEntryPage, { params: { id: String(b.identity.familyId) } });
    expect(other).not.toContain("Paid in dimes");
    expect(other).not.toContain("entry-store-h");
    expect((await audits("store.orders.family.read")).length).toBe(1);
    // Without Store.Orders.Read, the panel isn't drawn and nothing is read.
    const rosterOnly = await staffWith("roster@club.example", "Roster.Read");
    asStaff(rosterOnly);
    expect(await renderPage(RosterEntryPage, { params: { id: String(a.identity.familyId) } })).not.toContain("Paid in dimes");
    expect((await audits("store.orders.family.read")).length).toBe(1);
  });

  it("Download orders: the permission first, audited, a line for each piece, a formula made text", async () => {
    const download = (q = "") => downloadRoute(new Request(`http://localhost/staff/store/orders/download${q}`));
    signedOut();
    expect((await download()).status).toBe(307);
    const nobody = await staffWith("nobody@club.example", "Roster.Read");
    asStaff(nobody);
    const refused = await download();
    expect(refused.headers.get("location")).toContain("/refused");
    asStaff(keeper);
    const res = await download("?show=all");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="store-orders-\d{4}-\d{2}-\d{2}\.csv"$/);
    const text = await res.text();
    expect(text).toContain("\"'=HYPERLINK(\"\"http://evil.example\"\")\"");
    expect(text).toContain("Paid in dimes");
    expect(text).toContain(order.slice(0, 8));
    const [row] = await audits("store.orders.downloaded");
    expect(row!.after).toEqual({ show: "all", soldTo: "everyone", orders: 1, lines: 1 });
    expect((await download("?show=waiting").then((r) => r.text())).split("\r\n").filter(Boolean).length).toBe(1); // the header alone
    expect(await db.select().from(storeOrder).where(and(eq(storeOrder.id, order), eq(storeOrder.state, "paid")))).toHaveLength(1);
  });
});
