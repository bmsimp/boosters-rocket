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
// A store plugin for tests, as in store-shipping.test.ts: it can charge for shipping.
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

import { inspect } from "node:util";
import { asc, eq, sql } from "drizzle-orm";
import { asParent, asStaff, pageOutcome, renderPage, revalidatedPaths, signedOut } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { AccessDenied } from "@/lib/guards";
import { auditLog, parent, role, roleAssignment, roleRule, storeOrder, storeOrderAddress, storeOrderLine, storeOrderMail } from "@/lib/db/schema";
import { cleanUp, SHIP_ADDRESS_DAYS, STORE_MAIL_DAYS } from "@/lib/jobs/cleanup";
import { runDueJobs } from "@/lib/jobs/runner";
import { myOrder } from "@/lib/store/my-store";
import { readBackOrders } from "@/lib/store/read-back";
import { changeAddress, sentOrders } from "@/lib/store/sending";
import { sendOrderSentMail } from "@/lib/store/sent-mail";
import { ordersToShip } from "@/lib/store/staff";
import type { ShipAddress } from "@/lib/store/shipping-rules";
import { changeAddressAction, markSentAction, undoSentAction } from "@/app/staff/(app)/store/actions";
import { GET as addressesRoute } from "@/app/staff/(app)/store/orders/addresses/route";
import { GET as downloadRoute } from "@/app/staff/(app)/store/orders/download/route";
import StoreOrdersPage from "@/app/staff/(app)/store/orders/page";
import StaffOrderPage from "@/app/staff/(app)/store/orders/[orderId]/page";
import { storeHomeLines } from "@/app/staff/(app)/store-home";
import OrderPage from "@/app/(parent)/store/orders/[orderId]/page";
import { resetDb, seedStaff, seedWorkingMail } from "../helpers/db";
import { FAMILY_A, FAMILY_B, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { makeTestStore, seedShipping, seedStoreItem, seedStoreOrder, seedStoreWhere } from "../helpers/store";

/**
 * Sending store orders, slice H2 (docs/superpowers/specs/2026-12-22-store-shipping-design.md, sections 2, 3, 5 and 7): To
 * ship, Mark as sent and its undo, the one email, Change the address, the two downloads, and who may see an address. No
 * real mail: the sender is replaced above.
 */
const TO_A: ShipAddress = { name: "Alma Quill", line1: "12 Example Street", line2: "Unit 4", city: "Springfield", state: "IL", zip: "62701" };
const TO_B: ShipAddress = { name: "Bram Yarrow", line1: "9 Other Road", line2: "", city: "Riverton", state: "WI", zip: "53722" };
const partsOf = (a: ShipAddress) => [a.name, a.line1, a.city, a.zip];
const NOTHING_SENT = { sent: 0, failed: 0, retrying: 0 };
const USPS = { carrier: "usps", tracking: "9400 1000 0000 0000 0000 00" };
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(asc(auditLog.id));
const orderNow = async (id: string) => (await db.select().from(storeOrder).where(eq(storeOrder.id, id)))[0]!;
const mails = () => db.select().from(storeOrderMail).orderBy(asc(storeOrderMail.createdAt), asc(storeOrderMail.id));
const addressOf = async (id: string) => (await db.select().from(storeOrderAddress).where(eq(storeOrderAddress.orderId, id)))[0];
const list = (show: string) => renderPage(StoreOrdersPage, { searchParams: { show } });
const staffOrder = (orderId: string) => pageOutcome(StaffOrderPage, { params: { orderId } });
const get = (route: (r: Request) => Promise<Response>, q = "") => route(new Request(`http://localhost/staff/store/orders/download${q}`));
const cells = (csv: string) => csv.replace("\uFEFF", "").trim().split(/\r?\n/).map((l) => l.slice(1, -1).split('","'));

async function staffWith(email: string, ...patterns: string[]) {
  const s = await seedStaff({ email, name: email.split("@")[0] });
  const [r] = await db.insert(role).values({ key: `r-${email}`, name: `Role ${email}` }).returning();
  await db.insert(roleRule).values(patterns.map((pattern) => ({ roleId: r!.id, kind: "include" as const, pattern })));
  await db.insert(roleAssignment).values({ roleId: r!.id, staffUserId: s.id });
  return s;
}

let a: SeededParent, b: SeededParent, keeper: Awaited<ReturnType<typeof staffWith>>, sticker: string;
let mine: string, theirs: string;

const order = (p: SeededParent, address: ShipAddress | null, ref: string) => seedStoreOrder({
  familyId: p.identity.familyId, placedBy: p.identity.parentId, source: "teststore", payPlugin: "teststore", providerRef: ref,
  ...(address ? { ship: { cents: 800, address } } : {}),
  lines: [{ optionId: sticker, itemName: "Window sticker", optionName: "One size", quantity: 2, priceCents: 400, forName: "The family" }],
});

beforeEach(async () => {
  await resetDb();
  mail.outbox.length = 0; mail.refuse.clear(); mail.down = false;
  signedOut();
  held.store = makeTestStore();
  held.store.ships = true;
  a = await seedSignedInParent(FAMILY_A);
  b = await seedSignedInParent(FAMILY_B);
  await seedStoreWhere("teststore");
  await seedShipping({ on: true, flatCents: 800, heavyCents: 300 });
  await seedWorkingMail();
  sticker = (await seedStoreItem({ name: "Window sticker", source: "teststore", ships: "yes", options: [{ name: "One size", priceCents: 400, stock: 50 }] })).optionIds[0]!;
  mine = await order(a, TO_A, "ref-a");
  theirs = await order(b, TO_B, "ref-b");
  keeper = await staffWith("keeper@club.example", "Store.Orders.Read", "Store.Orders.ReadWrite");
  asStaff(keeper);
});

describe("To ship", () => {
  it("lists the paid orders not sent yet with their addresses, the view audited without one", async () => {
    const pickup = await order(a, null, "ref-pick");
    const page = await list("ship");
    for (const words of ["2 orders to send.", "Mark as sent", "Change the address", "Download addresses", "$8.00 shipping", "$16.00", "Unit 4", ...partsOf(TO_A), ...partsOf(TO_B)]) expect(page).toContain(words);
    expect(page.match(/Window sticker/g)!.length).toBeGreaterThanOrEqual(2);
    expect((await audits("store.orders.addresses_read")).map((r) => [r.actorId, r.permission, r.after])).toEqual([[keeper.id, "Store.Orders.Read", { orders: 2 }]]);
    // The other views show none, and record no such read.
    for (const show of ["ready", "waiting", "picked", "all"]) {
      const other = await list(show);
      for (const part of [...partsOf(TO_A), ...partsOf(TO_B)]) expect(other).not.toContain(part);
    }
    expect(await audits("store.orders.addresses_read")).toHaveLength(1);
    expect(await list("ready")).toContain("1 order to hand out.");
    expect("notFound" in (await staffOrder(pickup))).toBe(true);
  });

  it("stays while orders wait after shipping is turned off, and is never offered to a club that didn't ship", async () => {
    await seedShipping({ on: false, flatCents: 800, heavyCents: 300 });
    held.store!.ships = false;
    expect(await list("ship")).toContain(TO_A.line1);
    expect((await markSentAction(mine, USPS)).ok).toBe(true);
    for (const table of [storeOrderMail, storeOrderAddress, storeOrderLine, storeOrder]) await db.delete(table);
    const page = await list("ship");
    expect(page).not.toContain("To ship");
    expect(page).toContain("Ready to pick up");
    expect(await audits("store.orders.addresses_read")).toHaveLength(1);
    expect(await storeHomeLines()).toEqual([]);
  });

  it("is counted on the staff home beside those to hand out, whatever the store is now", async () => {
    await order(a, null, "ref-pick");
    expect((await storeHomeLines()).map((l) => [l.words, l.href])).toEqual([["1 store order to hand out", "/staff/store/orders"], ["2 store orders to ship", "/staff/store/orders?show=ship"]]);
    await seedStoreWhere("none");
    expect((await storeHomeLines()).map((l) => l.words)).toEqual(["2 store orders to ship"]);
    await markSentAction(mine, USPS);
    expect(await ordersToShip()).toBe(1);
  });

  it("shows a reader the addresses and no press; without the permission, nothing", async () => {
    asStaff(await staffWith("reader@club.example", "Store.Orders.Read"));
    const page = await list("ship");
    expect(page).toContain(TO_A.line1);
    for (const words of ["Mark as sent", "Change the address"]) expect(page).not.toContain(words);
    for (const call of [() => markSentAction(mine, USPS), () => undoSentAction(mine), () => changeAddressAction(mine, TO_B)]) await expect(call()).rejects.toThrow(AccessDenied);
    asStaff(await staffWith("nobody@club.example", "Roster.Read"));
    expect("html" in (await pageOutcome(StoreOrdersPage, { searchParams: { show: "ship" } }))).toBe(false);
    expect("html" in (await staffOrder(mine))).toBe(false);
    expect((await get(addressesRoute)).headers.get("location")).toContain("/refused");
    signedOut();
    expect((await get(addressesRoute)).status).toBe(307);
    expect(await audits("store.orders.addresses_downloaded")).toEqual([]);
    expect(await mails()).toEqual([]);
  });
});

describe("Mark as sent", () => {
  it("marks it, audited with no address or number, and queues one email to the guardian who placed it", async () => {
    expect(await markSentAction(mine, USPS)).toEqual({ ok: true, message: "Marked sent. The portal is emailing the family." });
    expect(revalidatedPaths()).toContain("/staff/store/orders");
    expect(await orderNow(mine)).toMatchObject({ state: "paid", sentBy: keeper.id, carrier: "usps", tracking: USPS.tracking });
    expect(await mails()).toMatchObject([{ orderId: mine, toParentId: a.identity.parentId, status: "queued" }]);
    const [row] = await audits("store.order.sent");
    expect(row).toMatchObject({ actorId: keeper.id, permission: "Store.Orders.ReadWrite", targetId: mine, after: { family: String(a.identity.familyId), carrier: "usps", tracked: true } });
    expect(await list("ship")).not.toContain(TO_A.line1);
    expect(await sendOrderSentMail()).toEqual({ ...NOTHING_SENT, sent: 1 });
    expect(await sendOrderSentMail()).toEqual(NOTHING_SENT);
    expect(mail.outbox.map((m) => m.to)).toEqual([a.identity.email]);
    const m = mail.outbox[0]!;
    for (const words of ["Window sticker", ...partsOf(TO_A), "Unit 4", "USPS", USPS.tracking, `/store/orders/${mine}`]) expect(m.text).toContain(words);
    for (const words of partsOf(TO_B)) expect(m.text + m.html).not.toContain(words);
  });

  it("sends one email for two presses at once, and the second is refused", async () => {
    const r = await Promise.all([markSentAction(mine, USPS), markSentAction(mine, { carrier: "ups", tracking: "" })]);
    expect(r.map((x) => x.ok).sort()).toEqual([false, true]);
    expect(await mails()).toHaveLength(1);
    expect(await audits("store.order.sent")).toHaveLength(1);
    expect((await Promise.all([sendOrderSentMail(), sendOrderSentMail()])).reduce((n, x) => n + x.sent, 0)).toBe(1);
    expect(mail.outbox).toHaveLength(1);
  });

  it("goes with no carrier and no number, which the email then leaves out", async () => {
    expect((await markSentAction(mine, { carrier: "none", tracking: "" })).ok).toBe(true);
    expect((await markSentAction(theirs, { carrier: "another", tracking: "PARCEL 12345" })).ok).toBe(true);
    await sendOrderSentMail();
    const to = (p: SeededParent) => mail.outbox.find((m) => m.to === p.identity.email)!.text;
    for (const words of ["USPS", "UPS", "FedEx", "racking number", "null", "another"]) expect(to(a)).not.toContain(words);
    expect(to(b)).toContain("PARCEL 12345");
  });

  it("checks what it is sent, on the server", async () => {
    for (const tracking of ["1234567", "A".repeat(41), "12345678<b>", "https://evil.example"]) expect(await markSentAction(mine, { carrier: "usps", tracking })).toMatchObject({ ok: false, field: "tracking" });
    expect(await markSentAction(mine, { carrier: "dhl", tracking: "" })).toMatchObject({ ok: false, field: "carrier" });
    for (const [id, input] of [["not-an-id", USPS], [mine, null], [mine, { carrier: "usps" }], [mine, { ...USPS, email: "x@evil.example" }], [mine, { carrier: 1, tracking: "" }], [mine, { carrier: "usps", tracking: "9".repeat(500) }]] as const)
      expect((await markSentAction(id, input)).ok).toBe(false);
    expect(await orderNow(mine)).toMatchObject({ sentAt: null });
    expect(await mails()).toEqual([]);
  });

  it("refuses an order that isn't paid, is picked up at the table, or is refunded", async () => {
    const pickup = await order(a, null, "ref-pick");
    expect((await markSentAction(pickup, USPS)).ok).toBe(false);
    await db.update(storeOrder).set({ state: "refunded", closedAt: new Date() }).where(eq(storeOrder.id, mine));
    await db.update(storeOrder).set({ state: "waiting", paidAt: null }).where(eq(storeOrder.id, theirs));
    for (const id of [mine, theirs]) expect(await markSentAction(id, USPS)).toEqual({ ok: false, errors: ["That order isn't waiting to be sent any more. Reload the page."] });
    expect(await mails()).toEqual([]);
  });
});

describe("Undo sent", () => {
  it("puts the order back in To ship and sends nothing; marked again, one new email goes", async () => {
    await markSentAction(mine, USPS);
    await sendOrderSentMail();
    const all = await list("all");
    expect(all).toContain("Undo sent");
    expect(all).toContain(`/staff/store/orders/${mine}`);
    expect((await sentOrders([mine])).get(mine)).toMatchObject({ emailed: true, notEmailed: null });
    expect(await undoSentAction(mine)).toEqual({ ok: true, message: "No longer marked sent. The order is back in To ship." });
    expect(await orderNow(mine)).toMatchObject({ sentAt: null, sentBy: null, carrier: null, tracking: null });
    expect(await list("ship")).toContain(TO_A.line1);
    expect((await audits("store.order.sent_undone"))[0]).toMatchObject({ targetId: mine, before: { carrier: "usps", tracked: true, sentBy: keeper.id } });
    expect(await sendOrderSentMail()).toEqual(NOTHING_SENT);
    expect((await undoSentAction(mine)).ok).toBe(false);
    await markSentAction(mine, { carrier: "ups", tracking: "1Z999AA10123456784" });
    expect((await sendOrderSentMail()).sent).toBe(1);
    expect(mail.outbox).toHaveLength(2);
  });

  it("drops an email that hasn't gone yet", async () => {
    await markSentAction(mine, USPS);
    expect((await sentOrders([mine])).get(mine)).toMatchObject({ emailed: false, notEmailed: null });
    expect(await undoSentAction(mine)).toEqual({ ok: true, message: "No longer marked sent. The order is back in To ship. The email hadn't gone, so the family won't get it." });
    expect(await mails()).toEqual([]);
    expect(await sendOrderSentMail()).toEqual(NOTHING_SENT);
    expect(mail.outbox).toEqual([]);
  });

  it("keeps the address when the daily clean-up runs in the same moment", async () => {
    await markSentAction(mine, USPS);
    const later = new Date(Date.now() + (SHIP_ADDRESS_DAYS + 1) * 86_400_000);
    // The undo is held at its last step, with the order locked, until the clean-up waits for that order.
    const waiting = async (n: number) => {
      for (let i = 0; i < 100; i++) {
        const [r] = (await db.execute(sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`)) as unknown as { n: number }[];
        if (r!.n >= n) return;
        await new Promise((done) => setTimeout(done, 50));
      }
      expect.fail(`${n} must be waiting`);
    };
    let undo!: ReturnType<typeof undoSentAction>, clean!: Promise<{ shipAddresses: number }>;
    await db.transaction(async (tx) => {
      await tx.select().from(storeOrderMail).where(eq(storeOrderMail.orderId, mine)).for("update");
      undo = undoSentAction(mine);
      await waiting(1);
      clean = db.transaction((t) => cleanUp(t, later));
      await waiting(2);
    });
    expect((await undo).ok).toBe(true);
    expect((await clean).shipAddresses).toBe(0);
    expect(await addressOf(mine)).toMatchObject({ line1: TO_A.line1 });
  });

  it("is refused once the address is gone, and for a refunded order, each in its words and not offered", async () => {
    await markSentAction(mine, USPS);
    await markSentAction(theirs, USPS);
    await db.delete(storeOrderAddress).where(eq(storeOrderAddress.orderId, mine));
    await db.update(storeOrder).set({ state: "refunded", closedAt: new Date() }).where(eq(storeOrder.id, theirs));
    expect(await undoSentAction(mine)).toEqual({ ok: false, errors: ["That order's address has been removed, so it can't go back to To ship."] });
    expect(await undoSentAction(theirs)).toEqual({ ok: false, errors: ["That order was refunded, so it stays marked sent."] });
    expect(await list("all")).not.toContain("Undo sent");
    expect((await orderNow(mine)).sentAt).not.toBeNull();
    expect(await undoSentAction("nope")).toMatchObject({ ok: false });
  });
});

describe("the email that doesn't go", () => {
  it("leaves the order Sent and says so, after three refusals of the address", async () => {
    mail.refuse.add(a.identity.email);
    await markSentAction(mine, USPS);
    expect(await list("all")).not.toContain("Email not sent");
    await sendOrderSentMail();
    expect((await sentOrders([mine])).get(mine)).toMatchObject({ notEmailed: "trying", canUndo: true });
    await sendOrderSentMail();
    await sendOrderSentMail();
    expect((await mails())[0]).toMatchObject({ status: "failed", tries: 3 });
    expect((await orderNow(mine)).sentAt).not.toBeNull();
    const all = await list("all");
    expect(all).toContain("Email not sent");
    const one = await staffOrder(mine);
    if (!("html" in one)) return expect.fail("the order's page must render");
    expect(one.html).toMatch(/Shipping<\/dt><dd[^>]*>\$8\.00<\/dd>.*Total<\/dt><dd[^>]*>\$16\.00<\/dd>/);
    for (const words of ["Email not sent", "Please let them know another way.", "USPS", USPS.tracking, "Undo sent"]) expect(one.html).toContain(words);
    for (const part of partsOf(TO_A)) expect(one.html).not.toContain(part);
    expect((await audits("store.order.read"))[0]).toMatchObject({ targetId: mine, permission: "Store.Orders.Read", after: { family: String(a.identity.familyId) } });
  });

  it("waits out an outage without counting a try, and is late after 15 minutes with no mail at all", async () => {
    await markSentAction(mine, USPS);
    mail.down = true;
    const now = new Date();
    expect((await sendOrderSentMail(now)).retrying).toBe(1);
    expect((await mails())[0]).toMatchObject({ status: "queued", tries: 0 });
    mail.down = false;
    expect(await sendOrderSentMail(new Date(now.getTime() + 60_000))).toEqual(NOTHING_SENT);
    expect((await sendOrderSentMail(new Date(now.getTime() + 5 * 60_000))).sent).toBe(1);
    expect((await sentOrders([mine])).get(mine)!.notEmailed).toBeNull();
    await markSentAction(theirs, USPS);
    const late = async (minutes: number) => (await sentOrders([theirs], new Date(Date.now() + minutes * 60_000))).get(theirs)!.notEmailed;
    expect([await late(1), await late(16)]).toEqual([null, "trying"]);
  });

  it("never goes to a guardian blocked since, and says so", async () => {
    await markSentAction(mine, USPS);
    await db.update(parent).set({ blocked: true }).where(eq(parent.id, a.identity.parentId));
    expect(await sendOrderSentMail()).toEqual({ ...NOTHING_SENT, failed: 1 });
    expect(mail.outbox).toEqual([]);
    expect((await sentOrders([mine])).get(mine)!.notEmailed).toBe("failed");
  });

  it("is forgotten 90 days on, and not a moment before", async () => {
    const now = new Date("2027-06-01T12:00:00Z"), edge = now.getTime() - STORE_MAIL_DAYS * 86_400_000;
    await db.insert(storeOrderMail).values([[mine, edge - 1000], [theirs, edge]].map(([orderId, at]) => ({ orderId: orderId as string, toParentId: a.identity.parentId, status: "sent" as const, sentAt: new Date(at as number), createdAt: new Date(at as number) })));
    expect((await db.transaction((tx) => cleanUp(tx, now))).storeMail).toBe(1);
    expect((await mails()).map((m) => m.orderId)).toEqual([theirs]);
  });

  it("is the worker's, at each wake", async () => {
    await markSentAction(mine, USPS);
    await runDueJobs();
    expect(mail.outbox.filter((m) => m.text.includes(`/store/orders/${mine}`))).toHaveLength(1);
  });
});

describe("Change the address", () => {
  const fixed: ShipAddress = { ...TO_A, line1: "14 Example Street", zip: "62701-1234" };
  it("changes where it goes and nothing it cost, audited by the parts' names alone", async () => {
    const before = await orderNow(mine);
    expect(await changeAddressAction(mine, fixed)).toEqual({ ok: true, message: "Address changed. What the family paid for shipping stays the same." });
    expect(await addressOf(mine)).toMatchObject({ line1: "14 Example Street", line2: "Unit 4", zip: "62701-1234" });
    expect(await orderNow(mine)).toMatchObject({ shipCents: before.shipCents, totalCents: before.totalCents, sentAt: null });
    expect((await audits("store.order.address_changed")).map((r) => [r.targetId, r.before, r.after])).toEqual([[mine, null, { family: String(a.identity.familyId), changed: ["line1", "zip"] }]]);
    expect(await addressOf(theirs)).toMatchObject({ line1: TO_B.line1 });
  });

  it("is checked as at checkout, field by field, and takes only what the page sends", async () => {
    expect(await changeAddressAction(mine, { ...fixed, zip: "1", state: "ZZ" })).toMatchObject({ ok: false, fields: { zip: expect.any(String), state: expect.any(String) } });
    for (const input of [null, { ...fixed, orderId: theirs }, { name: "x" }, { ...fixed, line1: 4 }]) expect((await changeAddressAction(mine, input)).ok).toBe(false);
    expect(await addressOf(mine)).toMatchObject({ line1: TO_A.line1 });
  });

  it("never puts an address in the error when the save fails", async () => {
    await db.execute(sql`ALTER TABLE store_order_address ADD CONSTRAINT test_refuses CHECK (line1 <> '14 Example Street')`);
    try {
      const failed: unknown = await changeAddress(mine, fixed, { actor: { door: "staff", id: keeper.id, label: "keeper" }, ip: null, permission: "Store.Orders.ReadWrite" }).then(() => null, (e: unknown) => e);
      expect(failed).toBeInstanceOf(Error);
      const said = inspect(failed, { depth: 10, showHidden: true });
      expect(said).toContain("A store order's address could not be saved");
      for (const part of [...partsOf(fixed), ...partsOf(TO_A)]) expect(said).not.toContain(part);
    } finally {
      await db.execute(sql`ALTER TABLE store_order_address DROP CONSTRAINT test_refuses`);
    }
    expect(await addressOf(mine)).toMatchObject({ line1: TO_A.line1 });
  });

  it("is refused once the order is sent, on the server too", async () => {
    await markSentAction(mine, USPS);
    expect((await changeAddressAction(mine, fixed)).ok).toBe(false);
    expect(await addressOf(mine)).toMatchObject({ line1: TO_A.line1 });
  });
});

describe("the downloads", () => {
  it("Download addresses holds each order to send on a line, made safe for a spreadsheet, audited by a count", async () => {
    await db.update(storeOrderAddress).set({ name: "=HYPERLINK(1)" }).where(eq(storeOrderAddress.orderId, theirs));
    const res = await get(addressesRoute);
    expect([res.status, res.headers.get("cache-control"), res.headers.get("content-disposition"), res.headers.get("x-content-type-options")]).toEqual([200, "no-store", 'attachment; filename="store-addresses.csv"', "nosniff"]);
    const rows = cells(await res.text());
    expect(rows[0]).toEqual(["Order", "Name", "Address", "Apartment or unit", "City", "State", "ZIP code"]);
    expect(rows.slice(1)).toEqual([[mine.slice(0, 8), TO_A.name, TO_A.line1, "Unit 4", "Springfield", "IL", "62701"], [theirs.slice(0, 8), "'=HYPERLINK(1)", TO_B.line1, "", "Riverton", "WI", "53722"]]);
    expect((await audits("store.orders.addresses_downloaded")).map((r) => [r.actorId, r.after])).toEqual([[keeper.id, { orders: 2 }]]);
    await markSentAction(mine, USPS);
    expect(cells(await (await get(addressesRoute)).text())).toHaveLength(2);
  });

  it("Download orders has Shipping and Sent on before its last two columns, on an order's first line only, and never holds an address", async () => {
    const two = await seedStoreOrder({ familyId: a.identity.familyId, placedBy: a.identity.parentId, source: "teststore", payPlugin: "teststore", providerRef: "ref-two", ship: { cents: 1100, address: TO_A },
      lines: ["Test", "The family"].map((forName) => ({ optionId: sticker, itemName: "Window sticker", optionName: "One size", quantity: 1, priceCents: 400, forName })) });
    await markSentAction(two, USPS);
    const text = await (await get(downloadRoute, "?show=all")).text(), rows = cells(text);
    expect(rows[0]!.slice(-4, -2)).toEqual(["Shipping", "Sent on"]);
    const of = rows.filter((r) => r[0] === two.slice(0, 8) || r.includes(two.slice(0, 8))).map((r) => r.slice(-4, -2));
    expect(of).toEqual([["$11.00", expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/)], ["", ""]]);
    expect(rows.find((r) => r.includes(mine.slice(0, 8)))!.slice(-4, -2)).toEqual(["$8.00", ""]);
    for (const part of [...partsOf(TO_A), ...partsOf(TO_B)]) expect(text).not.toContain(part);
    expect(cells(await (await get(downloadRoute, "?show=ship")).text())).toHaveLength(3);
  });
});

describe("the family's order page", () => {
  it("says when, by whom and its number, linked to USPS, UPS or FedEx alone", async () => {
    for (const [carrier, tracking, host] of [["usps", USPS.tracking, "usps.com"], ["ups", "1Z999AA10123456784", "ups.com"], ["fedex", "123456789012", "fedex.com"], ["another", "PARCEL 12345", null]] as const) {
      asStaff(keeper);
      expect((await markSentAction(mine, { carrier, tracking })).ok).toBe(true);
      asParent(a.identity);
      const html = await renderPage(OrderPage, { params: { orderId: mine } });
      expect(html).toContain(tracking);
      expect(html).toContain(TO_A.line1);
      expect(html).not.toContain("Shipping to");
      const link = /<a[^>]*href="(https:[^"]+)"[^>]*>[^<]*<\/a>/.exec(html.slice(html.indexOf("Tracking number")))?.[1] ?? null;
      if (host) expect(new URL(link!.replaceAll("&amp;", "&")).hostname.endsWith(host)).toBe(true);
      else expect(html.slice(html.indexOf("Tracking number"), html.indexOf("What you ordered"))).not.toContain("<a");
      asStaff(keeper);
      await undoSentAction(mine);
    }
  });

  it("is never another family's, sent or not, and no address is in any audit row", async () => {
    await markSentAction(theirs, USPS);
    await changeAddressAction(mine, { ...TO_A, city: "Shelbyville" });
    await list("ship"); await staffOrder(theirs); await get(addressesRoute); await get(downloadRoute, "?show=all");
    await sendOrderSentMail();
    expect(mail.outbox.map((m) => m.to)).toEqual([b.identity.email]);
    for (const part of partsOf(TO_A)) expect(mail.outbox[0]!.text).not.toContain(part);
    signedOut();
    asParent(a.identity);
    expect("notFound" in (await pageOutcome(OrderPage, { params: { orderId: theirs } }))).toBe(true);
    expect(await myOrder(a.identity.familyId, theirs)).toBeNull();
    const html = await renderPage(OrderPage, { params: { orderId: mine } });
    for (const part of [...partsOf(TO_B), USPS.tracking]) expect(html).not.toContain(part);
    const log = JSON.stringify(await db.select().from(auditLog));
    for (const part of [...partsOf(TO_A), ...partsOf(TO_B), "Shelbyville", USPS.tracking]) expect(log).not.toContain(part);
    for (const call of [() => markSentAction(mine, USPS), () => undoSentAction(theirs), () => changeAddressAction(mine, TO_B)]) await expect(call()).rejects.toThrow(AccessDenied);
  });
});

describe("an order refunded late, its notice missed", () => {
  it("is read back while it waits to be sent, however old, and its address goes by the rule for a refunded one", async () => {
    const DAY = 86_400_000, old = new Date(Date.now() - 200 * DAY);
    await db.update(storeOrder).set({ createdAt: old, paidAt: old }).where(eq(storeOrder.id, mine));
    held.store!.states.set("ref-a", { state: "refunded", paidCents: 1600 });
    await readBackOrders();
    const o = await orderNow(mine);
    expect(o.state).toBe("refunded");
    expect(await list("ship")).not.toContain(TO_A.line1);
    const clean = (days: number) => db.transaction((tx) => cleanUp(tx, new Date(o.closedAt!.getTime() + days * DAY)));
    await clean(SHIP_ADDRESS_DAYS - 1);
    expect(await addressOf(mine)).toBeDefined();
    await clean(SHIP_ADDRESS_DAYS + 1);
    expect(await addressOf(mine)).toBeUndefined();
    expect((await audits("store.order.address_removed")).map((r) => [r.targetId, r.after])).toEqual([[mine, { why: "past_its_time" }]]);
  });
});
