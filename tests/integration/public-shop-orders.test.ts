import { describe, it, expect, beforeEach, vi } from "vitest";

type Msg = { to: string; subject: string; text: string; html: string };
const mail = vi.hoisted(() => ({ outbox: [] as Msg[], refuse: new Set<string>(), down: false }));
vi.mock("@/lib/mail/senders", async () => {
  const { MailSendError } = await import("@/lib/mail/types");
  return {
    SMTP_PASSWORD_AAD: "mail:smtp-password",
    buildSender: async () => async (m: Msg) => {
      if (mail.down) throw new MailSendError("The mail server couldn't be reached. (ECONNREFUSED)");
      if (mail.refuse.has(m.to)) throw new MailSendError("The mail server refused this address. (550)", true);
      mail.outbox.push(m);
    },
  };
});
const held = vi.hoisted(() => ({ store: null as null | import("../helpers/store").TestStore }));
vi.mock("@/plugins/index", async (original) => {
  const real = await original<typeof import("@/plugins/index")>();
  return {
    ...real,
    storeProvider: async () => held.store?.plugin ?? null,
    installedPlugin: (key: string) => (held.store && key === held.store.plugin.key ? held.store.plugin : real.installedPlugin(key)),
    get INSTALLED() { return held.store ? [...real.INSTALLED, held.store.plugin] : real.INSTALLED; },
  };
});

import { asc, eq, sql } from "drizzle-orm";
import { asParent, asStaff, fromIp, renderPage, signedOut } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { AccessDenied } from "@/lib/guards";
import { auditLog, setting, storeBuyer, storeItem, storeOrder, storeReceiptMail } from "@/lib/db/schema";
import { cleanUp } from "@/lib/jobs/cleanup";
import { runDueJobs } from "@/lib/jobs/runner";
import { SOLD_TO } from "@/lib/store/staff";
import { PUBLIC_SHOP_KEY } from "@/lib/store/rules";
import { readBackOrders, readOrdersAgain } from "@/lib/store/read-back";
import { removeBuyers } from "@/lib/store/buyers";
import { sendReceipts } from "@/lib/store/receipt-mail";
import { shopOrderPath } from "@/lib/store/shop-link";
import { checkoutShopAction, checkShopOrderAction, priceShopBagAction } from "@/app/shop/actions";
import { markPickedUpAction, sendReceiptAgainAction, undoPickedUpAction } from "@/app/staff/(app)/store/actions";
import { closeShopAction, openShopAction, savePickUpAction, setStoreWhereAction } from "@/app/staff/(app)/settings/store/actions";
import StoreSettingsPage from "@/app/staff/(app)/settings/store/page";
import StoreItemsPage from "@/app/staff/(app)/store/items/page";
import StoreOrdersPage from "@/app/staff/(app)/store/orders/page";
import { GET as downloadRoute } from "@/app/staff/(app)/store/orders/download/route";
import FamilyOrdersPage from "@/app/(parent)/store/page";
import { resetDb, seedStaff, seedWorkingMail } from "../helpers/db";
import { FAMILY_A, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { openPublicShop } from "../helpers/public-shop";
import { makeTestStore, seedStoreItem, seedStoreOrder, seedStoreWhere, type TestStore } from "../helpers/store";

/**
 * What staff do with the public shop, and what the portal keeps of a buyer: slice S3 of
 * docs/superpowers/specs/2026-12-22-public-shop-design.md, sections 3 and 6. Opening and closing it, buyers' orders beside
 * families', the one receipt, and the day their details go. No real mail: the sender is replaced above.
 */
const DANA = { name: "Dana Ortiz", email: "dana.ortiz@example.net", pickupName: "Uncle Fennimore" };
const PICK_UP = "At the booster table, any home game";
let t: TestStore, admin: Awaited<ReturnType<typeof seedStaff>>, hoodie: { itemId: string; optionIds: string[] };
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(asc(auditLog.id));
const shop = async () => (await db.select().from(setting).where(eq(setting.key, PUBLIC_SHOP_KEY)))[0]?.value;
const receipt = async (id: string) => (await db.select().from(storeReceiptMail).where(eq(storeReceiptMail.orderId, id)))[0];
const buyer = async (id: string) => (await db.select().from(storeBuyer).where(eq(storeBuyer.orderId, id)))[0]!;
const orderNow = async (id: string) => (await db.select().from(storeOrder).where(eq(storeOrder.id, id)))[0]!;
const list = (q: Record<string, string> = {}) => renderPage(StoreOrdersPage, { searchParams: q });
const NONE = { sent: 0, failed: 0, retrying: 0 };

/** A buyer's order, placed as a buyer places it, and paid once `paid`. */
async function bought(about: Partial<typeof DANA> = {}, paid = true): Promise<string> {
  signedOut();
  fromIp("");
  const picks = [{ optionId: hoodie.optionIds[0]!, quantity: 1 }], bag = await priceShopBagAction(picks);
  if (!bag.ok || !bag.bag.open) throw new Error("not priced");
  const r = await checkoutShopAction(picks, bag.bag.stamp, { ...DANA, ...about }, crypto.randomUUID());
  if (!r.ok) throw new Error(r.errors.join(" "));
  const id = r.go.split("/").pop()!;
  if (paid) { t.states.set(`ref-${id}`, { state: "paid", paidCents: 3800 }); await readOrdersAgain("teststore", [`ref-${id}`]); }
  asStaff(admin);
  return id;
}
const familyOrder = (a: SeededParent) => seedStoreOrder({ familyId: a.identity.familyId, placedBy: a.identity.parentId, source: "teststore", payPlugin: "teststore", providerRef: "ref-family",
  lines: [{ optionId: hoodie.optionIds[0]!, itemName: "Band hoodie", optionName: "Medium", quantity: 1, priceCents: 3800, forName: "The family" }] });

beforeEach(async () => {
  await resetDb();
  mail.outbox.length = 0; mail.refuse.clear(); mail.down = false;
  t = makeTestStore();
  held.store = t;
  await seedStoreWhere("teststore");
  await openPublicShop();
  hoodie = await seedStoreItem({ name: "Band hoodie", source: "teststore", options: [{ name: "Medium", priceCents: 3800 }] });
  await db.update(storeItem).set({ publicShop: true });
  admin = await seedStaff({ email: "admin@club.test", name: "Admin", admin: true });
  asStaff(admin);
});

describe("Store settings, Public shop", () => {
  it("opens the shop only with how to pick up, something to sell and its service connected, each audited", async () => {
    await db.delete(setting).where(eq(setting.key, PUBLIC_SHOP_KEY));
    let html = await renderPage(StoreSettingsPage);
    for (const w of ["Public shop", "Only signed-in families can buy.", "How to pick up", "Open the shop"]) expect(html).toContain(w);
    for (const w of ["Copy the address", "Close the shop"]) expect(html).not.toContain(w);
    for (const bad of ["  \n ", "x".repeat(501)]) expect(await openShopAction(bad)).toMatchObject({ ok: false });
    for (const bad of [null, 5, {}, "x".repeat(2001)]) expect(await openShopAction(bad)).toMatchObject({ errors: ["That didn't go through. Reload the page and try again."] });
    await db.update(storeItem).set({ publicShop: false });
    expect(await openShopAction(PICK_UP)).toEqual({ ok: false, errors: ["No item is sold there yet. Choose items first."] });
    html = await renderPage(StoreSettingsPage);
    expect(html).toContain("No item is sold there yet.");
    expect(html).toContain("Choose items");
    for (const w of ["Open the shop", "How to pick up"]) expect(html).not.toContain(w); // no field to type in and lose
    await db.update(storeItem).set({ publicShop: true });
    t.plugin.slots["store.connect"]!.status = async () => ({ connected: false, account: null });
    expect(await openShopAction(PICK_UP)).toEqual({ ok: false, errors: ["The store isn't connected, so nobody could pay. Connect it first."] });
    expect(await renderPage(StoreSettingsPage)).toContain("so buyers can pay");
    t.plugin.slots["store.connect"]!.status = async () => ({ connected: true, account: "x" });
    expect((await shop() as { open?: boolean } | undefined)?.open ?? false).toBe(false);
    expect(await openShopAction(` ${PICK_UP} `)).toMatchObject({ ok: true });
    expect(await shop()).toEqual({ open: true, pickUp: PICK_UP });
    expect(await audits("store.public.opened")).toMatchObject([{ actorId: admin.id, permission: "Settings.Store.ReadWrite", after: { open: true, pickUp: PICK_UP } }]);
    html = await renderPage(StoreSettingsPage);
    for (const w of ["/shop. 1 item is sold there.", "Copy the address", "Save how to pick up", "Close the shop"]) expect(html).toContain(w);
    expect(await savePickUpAction("At the gate")).toMatchObject({ ok: true });
    expect(await savePickUpAction("")).toMatchObject({ ok: false });
    expect(await audits("store.public.changed")).toMatchObject([{ before: { pickUp: PICK_UP }, after: { pickUp: "At the gate" } }]);
    expect(await closeShopAction()).toMatchObject({ ok: true });
    expect(await closeShopAction()).toMatchObject({ ok: false });
    expect(await shop()).toEqual({ open: false, pickUp: "At the gate" });
    expect(await audits("store.public.closed")).toHaveLength(1);
  });

  it("is an Admin's alone, and there only for a store that can sell to the public", async () => {
    asStaff(await seedStaff({ email: "clerk@club.test" }));
    for (const press of [() => openShopAction(PICK_UP), () => savePickUpAction("x"), () => closeShopAction()]) await expect(press()).rejects.toBeInstanceOf(AccessDenied);
    asStaff(admin);
    held.store = null;
    await seedStoreWhere("portal");
    expect(await renderPage(StoreSettingsPage)).not.toContain("Public shop");
    for (const r of [await openShopAction(PICK_UP), await savePickUpAction("x")]) expect(r).toEqual({ ok: false, errors: ["The public shop is only for a store in Square or Stripe."] });
  });

  it("closes as the store moves, in the same press, which says so", async () => {
    const r = await setStoreWhereAction("none");
    expect(r).toMatchObject({ ok: true, message: expect.stringContaining("The public shop is closed.") });
    expect(await shop()).toMatchObject({ open: false });
    expect(await audits("store.public.closed")).toMatchObject([{ actorId: admin.id }]);
    await seedStoreWhere("teststore");
    expect(await setStoreWhereAction("none")).toMatchObject({ ok: true, message: expect.not.stringContaining("public shop") }); // already closed
    expect(await audits("store.public.closed")).toHaveLength(1);
  });

  it("Store items' Show says when an item goes into the public shop too", async () => {
    expect(await renderPage(StoreItemsPage)).toContain("Sold there");
    const { setItemShown } = await import("@/lib/store/staff");
    const op = { actor: { door: "staff" as const, id: admin.id, label: "x" }, ip: null, permission: "Store.Items.ReadWrite" };
    await setItemShown(hoodie.itemId, false, op);
    expect(await setItemShown(hoodie.itemId, true, op)).toEqual({ ok: true, message: "Shown to families, and in the public shop." });
    await openPublicShop({ open: false });
    await setItemShown(hoodie.itemId, false, op);
    expect(await setItemShown(hoodie.itemId, true, op)).toEqual({ ok: true, message: "Shown to families." });
  });
});

describe("Store orders", () => {
  it("lists a buyer's order beside a family's, linked nowhere, with whom it is sold to chosen under each view", async () => {
    const a = await seedSignedInParent(FAMILY_A);
    await familyOrder(a);
    await seedWorkingMail();
    const id = await bought();
    await sendReceipts();
    const unpaid = await bought({ name: "Bo Later", pickupName: "" }, false);
    const both = await list();
    for (const w of ["Dana Ortiz, public shop", DANA.pickupName, `Order <span class="num">${id.slice(0, 8)}`, a.spec.family.name, "Sold to", "Send the receipt again"]) expect(both).toContain(w);
    expect(both).not.toMatch(/<a [^>]*>Dana Ortiz/);
    expect(both).not.toContain(DANA.email);
    const families = await list({ to: "families" });
    expect(families).toContain(a.spec.family.name);
    expect(families).not.toContain("Dana Ortiz");
    const only = await list({ to: "public" });
    expect(only).toContain("Dana Ortiz");
    expect(only).not.toContain(a.spec.family.name);
    expect(only).toContain("/staff/store/orders/download?to=public");
    const waiting = await list({ show: "waiting", to: "public" });
    expect(waiting).toContain("Bo Later, public shop");
    expect(waiting).toContain("/staff/store/orders/download?show=waiting&amp;to=public");
    expect(waiting).not.toContain("Send the receipt again");
    expect(await orderNow(unpaid)).toMatchObject({ state: "waiting" });
    // Nothing of a buyer's order is a family's, on its page or anywhere.
    asParent(a.identity);
    expect(await renderPage(FamilyOrdersPage)).not.toContain(id.slice(0, 8));
  });

  it("has no Sold to for a club whose store can't sell to the public and never did", async () => {
    held.store = null;
    await seedStoreWhere("portal");
    expect(await list()).not.toContain("Sold to");
  });

  it("marks one picked up and undoes it, naming no family in the audit log", async () => {
    const id = await bought();
    expect(await markPickedUpAction([id])).toMatchObject({ ok: true, rows: [{ outcome: "done" }] });
    expect(await list({ show: "picked" })).toContain("The buyer sees the order as ready to pick up again.");
    expect(await undoPickedUpAction(id)).toMatchObject({ ok: true });
    const rows = JSON.stringify(await db.select().from(auditLog));
    expect(rows).not.toContain('"null"');
    for (const v of Object.values(DANA)) expect(rows).not.toContain(v);
  });

  it("downloads the view shown, with a buyer's email and where each was sold, a formula made text", async () => {
    const a = await seedSignedInParent(FAMILY_A);
    await familyOrder(a);
    await bought({ name: "=HYPERLINK(1)" });
    const csv = async (q: string) => (await (await downloadRoute(new Request(`http://localhost/staff/store/orders/download${q}`))).text()).replace("\uFEFF", "").trim().split(/\r?\n/).map((l) => l.slice(1, -1).split('","'));
    const all = await csv("");
    expect(all[0]!.slice(-2)).toEqual(["Email", "Sold in"]);
    expect(all).toHaveLength(3);
    const mine = all.find((r) => r.includes(DANA.email))!;
    expect(mine.slice(-2)).toEqual([DANA.email, "Public shop"]);
    expect(mine.some((c) => c.startsWith("="))).toBe(false);
    expect(mine.join()).toContain("'=HYPERLINK(1), public shop");
    expect(all.find((r) => r.at(-1) === "Store")!.at(-2)).toBe("");
    for (const to of SOLD_TO) expect((await csv(`?to=${to}`)).length).toBe(to === "everyone" ? 3 : 2);
    expect((await audits("store.orders.downloaded")).at(-1)).toMatchObject({ after: { show: "ready", soldTo: "public", orders: 1 } });
  });
});

describe("the receipt", () => {
  beforeEach(async () => { await seedWorkingMail(); });

  it("goes once, after the order is read back paid, however many ways said so at once", async () => {
    const id = await bought({}, false);
    expect(await sendReceipts()).toEqual(NONE);
    t.states.set(`ref-${id}`, { state: "paid", paidCents: 3800 });
    signedOut();
    await Promise.all([readOrdersAgain("teststore", [`ref-${id}`]), checkShopOrderAction(shopOrderPath(id).split("/").pop()), readBackOrders()]);
    expect(await receipt(id)).toMatchObject({ status: "queued" });
    await runDueJobs();
    await Promise.all([sendReceipts(), sendReceipts()]);
    expect(mail.outbox).toHaveLength(1);
    const m = mail.outbox[0]!;
    expect(m.to).toBe(DANA.email);
    for (const w of [id.slice(0, 8), "Band hoodie, Medium: 1 at $38.00", "$38.00", PICK_UP, shopOrderPath(id), "Powered by Boosters Rocket"]) expect(m.text).toContain(w);
    for (const w of [DANA.name, DANA.pickupName, "sign in", "family"]) expect(m.text.toLowerCase()).not.toContain(w.toLowerCase());
    expect(await receipt(id)).toMatchObject({ status: "sent", reason: null });
    const row = JSON.stringify(await db.select().from(auditLog));
    for (const v of [...Object.values(DANA), shopOrderPath(id).split(".")[1]!]) expect(row).not.toContain(v);
  });

  it("is the same for a parent's address, and none goes for a family's order, an unpaid or a refunded one", async () => {
    const a = await seedSignedInParent(FAMILY_A);
    await familyOrder(a);
    const first = await bought();
    const same = await bought({ email: a.identity.email });
    await bought({ email: "unpaid@example.net" }, false);
    const back = await bought({ email: "refunded@example.net" });
    t.states.set(`ref-${back}`, { state: "refunded", paidCents: 3800 });
    await readOrdersAgain("teststore", [`ref-${back}`]);
    expect(await receipt(back)).toBeUndefined();
    await sendReceipts();
    expect(mail.outbox.map((m) => m.to).sort()).toEqual([DANA.email, a.identity.email].sort());
    const bare = (to: string, id: string) => mail.outbox.find((m) => m.to === to)!.text.replaceAll(shopOrderPath(id), "LINK").replaceAll(id.slice(0, 8), "NUMBER");
    expect(bare(a.identity.email, same)).toBe(bare(DANA.email, first));
  });

  it("is tried again while mail is down or the address is refused, says so on the row, and never audits the address", async () => {
    const id = await bought();
    mail.down = true;
    expect(await sendReceipts()).toMatchObject({ retrying: 1 });
    expect(await list()).toContain("Receipt not sent");
    mail.down = false;
    expect(await sendReceipts()).toEqual(NONE); // waits its turn
    await db.update(storeReceiptMail).set({ nextTryAt: null });
    mail.refuse.add(DANA.email);
    for (let i = 0; i < 20 && (await receipt(id))!.status === "queued"; i++) { await sendReceipts(new Date(Date.now() + (i + 1) * 86_400_000)); }
    expect(await receipt(id)).toMatchObject({ status: "failed" });
    const page = await list();
    for (const w of ["Receipt not sent", "Send the receipt again"]) expect(page).toContain(w);
    expect((await audits("mail.failed")).length).toBeGreaterThan(0);
    expect(JSON.stringify(await db.select().from(auditLog))).not.toContain(DANA.email);
  });

  it("is sent again by staff who may change orders, once for two presses at once", async () => {
    const id = await bought();
    await sendReceipts();
    const two = await Promise.all([sendReceiptAgainAction(id), sendReceiptAgainAction(id)]);
    expect(two.filter((r) => r.ok)).toHaveLength(1);
    await sendReceipts();
    expect(mail.outbox).toHaveLength(2);
    expect(await audits("store.receipt.sent_again")).toMatchObject([{ actorId: admin.id, targetId: id, permission: "Store.Orders.ReadWrite" }]);
    // Refunded while one waits to go again: none goes.
    expect(await sendReceiptAgainAction(id)).toMatchObject({ ok: true });
    t.states.set(`ref-${id}`, { state: "refunded", paidCents: 3800 });
    await readOrdersAgain("teststore", [`ref-${id}`]);
    await sendReceipts();
    expect(mail.outbox).toHaveLength(2);
    const a = await seedSignedInParent(FAMILY_A);
    const unpaid = await bought({}, false);
    for (const other of [id, unpaid, await familyOrder(a), crypto.randomUUID()]) expect(await sendReceiptAgainAction(other)).toEqual({ ok: false, errors: ["Only a paid order from the public shop has a receipt to send. Reload the page."] });
    for (const bad of [null, "x", { id }]) expect(await sendReceiptAgainAction(bad)).toMatchObject({ ok: false });
    asStaff(await seedStaff({ email: "clerk@club.test" }));
    await expect(sendReceiptAgainAction(id)).rejects.toBeInstanceOf(AccessDenied);
  });
});

describe("a buyer's details", () => {
  const SYSTEM = { door: "system" as const, id: null, label: "clean-up" };
  /** Every table whose rows hold one of the three values, whatever the column. */
  async function holding(values: string[]): Promise<string[]> {
    const tables = (await db.execute(sql`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`)) as unknown as { name: string }[];
    expect(tables.length).toBeGreaterThan(50);
    // One question for all of them: a table each would be a hundred trips to the database.
    const typed = sql.join(values.map((v) => sql`(${v}::text)`), sql`, `);
    const each = tables.map(({ name }) => sql`select ${name}::text as name, v from typed where exists (select 1 from ${sql.identifier(name)} as r where strpos(lower(row_to_json(r)::text), lower(v)) > 0)`);
    const held = (await db.execute(sql`with typed(v) as (values ${typed}) ${sql.join(each, sql` union all `)}`)) as unknown as { name: string; v: string }[];
    return held.map(({ name, v }) => `${name}: ${v}`);
  }

  it("go after a year too when the order never settled either way: paid short, or its service gone", async () => {
    const stuck = await bought({ name: "Bo Later", email: "bo@example.net", pickupName: "" }, false);
    const now = new Date(), placed = (months: number, days: number) => { const d = new Date(now); d.setUTCMonth(d.getUTCMonth() - months); d.setUTCDate(d.getUTCDate() - days); return db.update(storeOrder).set({ createdAt: d }).where(eq(storeOrder.id, stuck)); };
    await placed(11, 20);
    expect(await db.transaction((tx) => removeBuyers(tx, now, SYSTEM))).toBe(0);
    await placed(12, 1);
    expect(await db.transaction((tx) => removeBuyers(tx, now, SYSTEM))).toBe(1);
    expect(await buyer(stuck)).toMatchObject({ name: null, email: null, removedAt: expect.any(Date) });
    expect(await orderNow(stuck)).toMatchObject({ state: "waiting" });
  });

  it("go a year after payment, or a week after closing unpaid, from every table, and the order stays", async () => {
    await seedWorkingMail();
    const paid = await bought(), unpaid = await bought({ name: "Bo Later", email: "bo@example.net", pickupName: "" }, false), fresh = await bought({ name: "Fresh Buyer", email: "fresh@example.net", pickupName: "" });
    mail.refuse.add(DANA.email);
    await sendReceipts();
    const values = [...Object.values(DANA), "Bo Later", "bo@example.net"];
    expect((await holding(values)).every((f) => f.startsWith("store_buyer:"))).toBe(true);
    expect(await holding(values)).toHaveLength(5);
    const now = new Date(), months = (n: number, days = 0) => { const d = new Date(now); d.setUTCMonth(d.getUTCMonth() - n); d.setUTCDate(d.getUTCDate() - days); return d; };
    const clean = async () => (await db.transaction((tx) => cleanUp(tx, now))).shopBuyers;
    await db.update(storeOrder).set({ paidAt: months(11, 20) }).where(eq(storeOrder.id, paid));
    await db.update(storeOrder).set({ state: "expired", closedAt: new Date(now.getTime() - 6 * 86_400_000) }).where(eq(storeOrder.id, unpaid));
    expect(await clean()).toBe(0);
    await db.update(storeOrder).set({ paidAt: months(12, 1) }).where(eq(storeOrder.id, paid));
    await db.update(storeOrder).set({ closedAt: new Date(now.getTime() - 8 * 86_400_000) }).where(eq(storeOrder.id, unpaid));
    expect(await clean()).toBe(2);
    expect(await clean()).toBe(0);
    expect(await holding(values)).toEqual([]);
    expect((await audits("store.buyer.removed")).map((r) => r.targetId).sort()).toEqual([paid, unpaid].sort());
    expect(await buyer(paid)).toMatchObject({ name: null, email: null, pickupName: null, removedAt: expect.any(Date) });
    expect(await receipt(paid)).toBeUndefined();
    expect(await buyer(fresh)).toMatchObject({ name: "Fresh Buyer", removedAt: null });
    expect(await orderNow(paid)).toMatchObject({ state: "paid", totalCents: 3800 });
    expect(await list({ show: "all", to: "public" })).toContain(`Public shop<span class="when">Order <span class="num">${paid.slice(0, 8)}`);
    expect(await sendReceiptAgainAction(paid)).toMatchObject({ ok: false });
    mail.refuse.clear();
    mail.outbox.length = 0;
    await sendReceipts(new Date(now.getTime() + 86_400_000));
    expect(mail.outbox.filter((m) => m.to === DANA.email)).toEqual([]);
  });
});
