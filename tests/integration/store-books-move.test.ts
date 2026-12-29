import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { asParent, asStaff, pageOutcome, renderPage, revalidatedPaths } from "../helpers/signed-in";

// QuickBooks is the stub here, never Intuit.
const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});

// What Store settings gives its form: a choice's words are drawn only once it is chosen.
const whereForm = vi.hoisted(() => ({ given: (options: unknown): void => { void options; } }));
vi.mock("@/app/staff/(app)/settings/store/where-form", () => ({ WhereForm: ({ options }: { options: unknown }) => { whereForm.given(options); return null; } }));

import { asc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, qboConnection, qboItem, qboStoreInvoice, qboStoreItem, setting, storeBagLine, storeItem, storeOption, storeOrder, storePhoto } from "@/lib/db/schema";
import { booksToMoveInto, movePlan } from "@/lib/store/books-move";
import { checkoutBag } from "@/lib/store/bag";
import { saveItem } from "@/lib/store/catalog";
import { runStoreJob } from "@/lib/store/job";
import { myBag, shownItems } from "@/lib/store/my-store";
import { moveStoreNow, paceState, readCatalogWhenDue } from "@/lib/store/pace";
import { setItemShown, setStoreWhere } from "@/lib/store/staff";
import { syncCatalog } from "@/lib/store/sync";
import { payWayOf, storeWhere } from "@/lib/store/where";
import { turnOffAccounting } from "@/lib/settings/turn-off";
import { turnOnAccounting } from "@/lib/settings/turn-on";
import { PLUGINS_ON_KEY } from "@/plugins/index";
import { quickbooks } from "@/plugins/quickbooks/plugin";
import { clearRosterOfOtherCompany, setRosterSource, setSwitchRecord, SWITCH_KEY } from "@/plugins/quickbooks/books/source";
import { ROSTER_LOCK } from "@/plugins/quickbooks/books/shape";
import { readItems } from "@/plugins/quickbooks/money/items";
import { beginStoreCheckout } from "@/plugins/quickbooks/store/writes";
import { updateSetupState } from "@/lib/setup/state";
import { readItemsAction } from "@/app/staff/(app)/store/actions";
import { POST as confirmRoute } from "@/app/staff/(app)/store/items/move/confirm/route";
import { ACTION_FAILED } from "@/app/components/action-error";
import { addToBagAction, checkoutAction } from "@/app/(parent)/store/actions";
import { failedWords, MOVE_CONFIRM, type MoveAnswer } from "@/app/staff/(app)/store/items/move-words";
import StoreSettingsPage from "@/app/staff/(app)/settings/store/page";
import StoreItemsPage from "@/app/staff/(app)/store/items/page";
import MoveStorePage from "@/app/staff/(app)/store/items/move/page";
import { scratchDatabase } from "../setup/database-url";
import { dropScratchDatabase, makeScratchDatabase } from "../setup/worker-databases";
import { accountingOff, resetDb, seedStaff } from "../helpers/db";
import { CHENOWETH, RIVERA, connectCompany } from "../helpers/money";
import { MONEY_REALM, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { startQboStub, type QboStub } from "../helpers/qbo-stub";
import { seedShipping, seedStoreItem, seedStoreWhere } from "../helpers/store";
import { shippingSetting } from "@/lib/store/shipping";
import { staffWith } from "../helpers/roster-writes";

/**
 * The move of the portal's own store into QuickBooks (the store spec, section 9.5; src/lib/store/books-move.ts): the
 * upgrade changes nothing, and neither does any read. Only staff's confirmed press moves it, in its own read's save and
 * only as they were shown (the owner's decision of 2026-11-30). Anything less changes nothing, and until
 * it moves the store and its checkout are the portal's as they were (tests/integration/store-quickbooks-portal.test.ts
 * holds that checkout, word for word as it was on main).
 */
let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());

const START = Date.parse("2026-12-01T06:00:00Z"), MIN = 60_000, HOUR = 60 * MIN;
const ITEM = (Id: string, Name: string, o: Record<string, unknown> = {}) => ({ Id, Name, FullyQualifiedName: Name, Type: "NonInventory", Active: true, UnitPrice: 10, Taxable: true, SyncToken: "0", ...o });
let keeper: Awaited<ReturnType<typeof staffWith>>, a: SeededParent;
let tee: { itemId: string; optionIds: string[] }, cap: typeof tee, lone: typeof tee;
const actor = () => ({ door: "staff" as const, id: keeper.id, label: keeper.email });
const op = (permission = "Store.Items.ReadWrite") => ({ actor: actor(), ip: null, permission });
const link = (itemId: string, itemQboId: string, realmId = MONEY_REALM) => db.insert(qboStoreItem).values({ itemId, itemQboId, realmId });
const itemRow = async (id: string) => (await db.select().from(storeItem).where(eq(storeItem.id, id)))[0]!;
/** The confirmed press's read, with `then` run once the items are read and kept, and before the store's save: where the accounts are read. */
const moveAfter = async (then: () => Promise<unknown>) => {
  const catalog = quickbooks.slots["store.catalog"], real = catalog.read;
  const spy = vi.spyOn(catalog, "read").mockImplementation(async (o) => { const items = await real(o); await then(); return items; });
  try { return await move(); } finally { spy.mockRestore(); }
};
/** The page's press, as its own code makes it (its guards: store-move-route.test.ts). */
const confirm = (seen: unknown) => confirmRoute(new Request(`http://localhost:3000${MOVE_CONFIRM}`, {
  method: "POST", headers: { origin: "http://localhost:3000", "sec-fetch-site": "same-origin", "content-type": "application/json" }, body: JSON.stringify({ seen }) }));
const pressMove = async (seen: unknown): Promise<MoveAnswer> => (await confirm(seen)).json() as Promise<MoveAnswer>;
/** Store items' way to the page that moves the store: a plain link, which no refresh can hold up. */
const REVIEW = 'href="/staff/store/items/move">Review moving this store</a>';
const pressOf = (seen: string) => ({ seen, permission: "Store.Items.ReadWrite", ip: null });
/** The save of staff's confirmed press of the plan they were shown (`seen`). */
const press = (seen: string) => syncCatalog(quickbooks, actor(), { asked: true, press: pressOf(seen) });
/** What staff do before they confirm: read the items again and look at the plan. What a test does to the next read waits for the press's. */
const look = async (): Promise<string> => {
  const { beforeItemsAnswer, failItems } = stub;
  stub.beforeItemsAnswer = null; stub.failItems = false;
  try { await readItems({ reason: "staff", actor: actor(), ip: null }); } finally { stub.beforeItemsAnswer = beforeItemsAnswer; stub.failItems = failItems; }
  return (await movePlan(quickbooks))?.digest ?? "0".repeat(64);
};
/** Staff look at the plan as it is now, then confirm it. */
const move = async () => press(await look());
const where = async () => (await db.select().from(setting).where(eq(setting.key, "store.where")))[0]?.value;
const moves = () => db.select().from(auditLog).where(eq(auditLog.action, "store.where.changed"));
/** Everything of the store's, and where it is: what nothing but a move may change. */
const everything = async () => JSON.stringify([await db.select().from(storeItem).orderBy(asc(storeItem.id)), await db.select().from(storeOption).orderBy(asc(storeOption.id)),
  await db.select().from(qboStoreItem).orderBy(asc(qboStoreItem.itemId)), await db.select().from(storeOrder).orderBy(asc(storeOrder.id)), await db.select().from(qboStoreInvoice), await where()]);

beforeEach(async () => {
  await resetDb();
  await updateSetupState({ status: "finished" });
  stub.reset();
  a = await seedSignedInParent(RIVERA);
  await connectCompany(stub);
  await seedStoreWhere("portal");
  keeper = await staffWith("keeper@club.example", ["Store.Items.ReadWrite"]);
  stub.items = [ITEM("71", "Spirit wear sales", { Description: "QuickBooks' own words" }), ITEM("72", "Fundraiser sales", { Type: "Service" })];
  await db.insert(qboItem).values(stub.items.map((i) => ({ qboId: String(i.Id), name: String(i.Name), type: String(i.Type), active: true, realmId: MONEY_REALM, readAt: new Date(START - HOUR) })));
  tee = await seedStoreItem({ name: "Band T-shirt", description: "Soft, in the club's blue.", place: 1, options: [{ name: "Youth M", priceCents: 1800, stock: 5 }, { name: "Adult L", priceCents: 2000 }] });
  cap = await seedStoreItem({ name: "Club cap", place: 2, options: [{ name: "One size", priceCents: 1200, stock: 10 }] });
  lone = await seedStoreItem({ name: "Car magnet", place: 3, options: [{ name: "One size", priceCents: 500, stock: 4 }] });
  await link(tee.itemId, "71");
  await link(cap.itemId, "72");
});

/** Family `p` puts this many of a size in its bag and checks out. */
async function buy(p: SeededParent, itemId: string, optionId: string, quantity = 1) {
  asParent(p.identity);
  expect((await addToBagAction(itemId, [{ optionId, quantity }], "family")).ok).toBe(true);
  return checkoutAction((await myBag(p.identity.familyId, await storeWhere())).stamp);
}

describe("the upgrade from main", () => {
  const { name: NAME, url: URL_ } = scratchDatabase("migrate_store");
  const folders: string[] = [];
  afterAll(async () => { for (const f of folders) rmSync(f, { recursive: true, force: true }); await dropScratchDatabase(NAME); }, 300_000);

  it("changes no store data: every row of every store table, the links and the settings are as they were", async () => {
    await makeScratchDatabase("migrate_store");
    const before = mkdtempSync(path.join(tmpdir(), "br-books-move-"));
    folders.push(before);
    cpSync("drizzle", before, { recursive: true });
    const journal = path.join(before, "meta", "_journal.json");
    const j = JSON.parse(readFileSync(journal, "utf8")) as { entries: { idx: number; tag: string }[] };
    expect(j.entries.filter((e) => e.idx === 75 || e.idx === 76).map((e) => e.tag)).toEqual(["0075_qbo_call_count", "0076_store_qbo_native"]);
    writeFileSync(journal, JSON.stringify({ ...j, entries: j.entries.filter((e) => e.idx <= 75) }));
    const pg = postgres(URL_, { max: 1, onnotice: () => {} });
    try {
      await migrate(drizzle(pg), { migrationsFolder: before });
      await pg`INSERT INTO setting (key, value) VALUES ('store.where', '{"where":"portal"}'), ('plugins.on', '["quickbooks"]') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
      const [i] = await pg`INSERT INTO store_item (source, name, description, shown, place) VALUES ('portal', 'Band T-shirt', 'Soft', true, 1) RETURNING id`;
      const [h] = await pg`INSERT INTO store_item (source, name, shown, place) VALUES ('portal', 'Hidden scarf', false, 2) RETURNING id`;
      await pg`INSERT INTO store_option (item_id, name, price_cents, stock, held, place) VALUES (${i!.id}, 'Youth M', 1800, 5, 2, 1), (${h!.id}, 'One size', 900, null, 0, 1)`;
      await pg`INSERT INTO qbo_store_item (item_id, item_qbo_id, realm_id) VALUES (${i!.id}, '71', ${MONEY_REALM})`;
      const tables = (await pg`SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' AND (table_name LIKE 'store_%' OR table_name LIKE 'qbo_%' OR table_name IN ('setting', 'audit_log'))`).map((r) => r.t as string).sort();
      expect(tables).toContain("qbo_store_item");
      const columns = new Map(await Promise.all(tables.map(async (t) => [t, (await pg`SELECT column_name AS c FROM information_schema.columns WHERE table_name = ${t} ORDER BY 1`).map((r) => `"${r.c}"`).join(", ")] as const)));
      const all = async () => JSON.stringify(await Promise.all(tables.map(async (t) => [t, await pg.unsafe(`SELECT ${columns.get(t)} FROM ${t} ORDER BY 1`)])));
      const was = await all();
      await migrate(drizzle(pg), { migrationsFolder: "drizzle" });
      expect(await all()).toBe(was);
      expect(await pg`SELECT own_sizes, own_description FROM store_item`).toEqual([{ own_sizes: false, own_description: "" }, { own_sizes: false, own_description: "" }]);
      // Every size keeps its price (above) and follows none.
      expect(await pg`SELECT price_follows FROM store_option`).toEqual([{ price_follows: false }, { price_follows: false }]);
      expect(await pg`SELECT source_price_cents FROM store_item`).toEqual([{ source_price_cents: null }, { source_price_cents: null }]);
    } finally { await pg.end(); }
    const statements = readFileSync("drizzle/0076_store_qbo_native.sql", "utf8").split("--> statement-breakpoint").map((s) => s.trim());
    expect(statements.filter((s) => !/^ALTER TABLE "\w+" ADD COLUMN /.test(s))).toEqual([]);
  }, 300_000);
});

describe("until the store moves", () => {
  it("a portal store's job reads QuickBooks' items and never moves it; staff's confirmed press does, once", async () => {
    const was = await everything();
    expect((await booksToMoveInto())!.key).toBe("quickbooks");
    expect(await runStoreJob(new Date(START))).toEqual({ ok: true });
    expect(await everything()).toBe(was);
    expect((await movePlan(quickbooks))!.blocked).toBeNull(); // it could be moved
    await seedShipping({ on: true, flatCents: 800, heavyCents: 300, product: { id: "1", scope: MONEY_REALM } });
    expect(await move()).toMatchObject({ ok: true, moved: true });
    expect(await where()).toEqual({ where: "quickbooks" });
    expect((await shippingSetting()).on).toBe(false); // chosen for the store the club had, as at any move
    expect((await moves())[0]).toMatchObject({ actorId: keeper.id, permission: "Store.Items.ReadWrite" });
    expect(await booksToMoveInto()).toBeNull();
    // And it never moves again, or back.
    await runStoreJob(new Date(START + 25 * HOUR));
    await move();
    expect(await moves()).toHaveLength(1);
  });

  it("a read that fails, is cut short, or can't be made changes nothing, pays as before, and is tried at its wait, not at every wake", async () => {
    const was = await everything();
    stub.failItems = true;
    const items = () => stub.apiCalls().filter((c) => /from Item\b/.test(c.query.get("query") ?? "")).length;
    for (let t = START; t < START + 8 * HOUR; t += 15 * MIN) await runStoreJob(new Date(t));
    expect(items()).toBe(4); // at 0, 1, 3 and 7 hours
    expect(await everything()).toBe(was);
    expect((await payWayOf(await storeWhere()))).toMatchObject({ kind: "accounting" });
    asStaff(keeper);
    const html = await renderPage(StoreItemsPage, { searchParams: {} });
    expect(html).toContain("This store hasn&#x27;t moved to QuickBooks yet");
    expect(html).toContain("The last read of QuickBooks didn&#x27;t work");
    expect(html).toContain("The items couldn&#x27;t be read from QuickBooks or saved.");
    stub.failItems = false;
    const seen = await look();
    // A list cut short: its first page comes, its second fails, and nothing of it is used.
    stub.items = [...stub.items, ...Array.from({ length: 1000 }, (_, n) => ITEM(String(2000 + n), `Item ${n}`))];
    let pages = 0;
    const from = items();
    stub.beforeItemsAnswer = async () => { pages += 1; stub.failNext = 2; return stub.items; }; // and fails again when a press asks once more
    expect((await press(seen)).ok).toBe(false);
    expect([pages, items() - from]).toEqual([1, 3]);
    expect(await everything()).toBe(was);
    expect(await db.select().from(qboItem)).toHaveLength(2);
  });

  it("a company the roster isn't from asks nothing and changes nothing, and staff read why", async () => {
    const was = await everything();
    await db.update(qboConnection).set({ realmId: "9130000000000999" });
    const from = stub.apiCalls().length;
    expect((await move()).ok).toBe(false);
    expect(stub.apiCalls().length).toBe(from);
    expect(await everything()).toBe(was);
    asStaff(keeper);
    expect(await renderPage(StoreItemsPage, { searchParams: {} })).toContain("First, an Admin needs to connect QuickBooks and read the roster, on its page in Settings.");
  });

  it("an empty list moves nothing: one that says nothing over a kept list, and one with nothing to sell", async () => {
    const was = await everything();
    stub.items = [];
    expect((await move()).ok).toBe(false); // QuickBooks doesn't lose every item at once
    expect(await everything()).toBe(was);
    stub.items = [ITEM("80", "Gift bundle", { Type: "Group" }), ITEM("81", "Free thing", { UnitPrice: 0 })];
    expect(await move()).toMatchObject({ ok: true, refused: "nothing_to_sell" });
    expect(await everything()).toBe(was);
    asStaff(keeper);
    const html = await renderPage(StoreItemsPage, { searchParams: {} });
    expect(html).toContain("QuickBooks has no product or service with a price, so add one there, then read the items again.");
    expect(html).not.toContain("Review moving this store");
  });

  it("never leaves families an empty store: when nothing they see would be left, the press is refused, and moves it once something would be", async () => {
    const was = await everything();
    for (const i of stub.items) i.UnitPrice = 0;
    stub.items.push(ITEM("73", "Raffle"));
    expect(await move()).toMatchObject({ ok: true, refused: "would_be_empty" });
    expect(await everything()).toBe(was);
    asStaff(keeper);
    const html = await renderPage(StoreItemsPage, { searchParams: {} });
    expect(html).toContain("Moving now would leave families with no items, so first choose a priced QuickBooks product for an item they see");
    expect(html).not.toContain("Review moving this store");
    stub.items[0]!.UnitPrice = 10;
    expect(await move()).toMatchObject({ ok: true, moved: true });
    expect(await where()).toEqual({ where: "quickbooks" });
  });

  it("with QuickBooks turned off while it is read, nothing changes; turned on again, no read moves it and a confirmed press does", async () => {
    const was = await everything();
    stub.beforeItemsAnswer = async () => { stub.beforeItemsAnswer = null; await accountingOff(); return stub.items; };
    await move();
    expect(await everything()).toBe(was);
    expect(await booksToMoveInto()).toBeNull();
    expect((await turnOnAccounting("quickbooks", { actor: actor(), ip: null })).ok).toBe(true);
    expect((await booksToMoveInto())!.key).toBe("quickbooks");
    await runStoreJob(new Date(START));
    expect(await everything()).toBe(was);
    expect((await payWayOf(await storeWhere()))).toMatchObject({ kind: "accounting" }); // its checkout is as it was
    expect(await move()).toMatchObject({ ok: true, moved: true });
  });

  it("with QuickBooks off the move isn't offered, and a press moves nothing", async () => {
    const seen = await look(), was = await everything();
    expect((await turnOffAccounting("quickbooks", { payments: "none", acknowledged: true, drawnFor: null }, { actor: actor(), ip: null })).ok).toBe(true);
    asStaff(keeper);
    const off = await renderPage(StoreItemsPage, { searchParams: {} });
    for (const words of ["Review moving this store", "hasn&#x27;t moved to QuickBooks yet", "items can&#x27;t be moved"]) expect(off).not.toContain(words);
    expect(await pageOutcome(MoveStorePage)).toEqual({ notFound: true });
    const from = stub.apiCalls().length;
    expect((await confirm(seen)).status).toBe(404);
    expect(stub.apiCalls().length).toBe(from);
    expect(await everything()).toBe(was);
  });

  it("says what stopped the last read, and beside it what stands in the way of the move", async () => {
    asStaff(keeper);
    const staff = async () => { await db.execute(sql`update setting set value = value - 'staffAt' where key = 'store.catalog.pace.quickbooks'`); return readItemsAction(); };
    await db.transaction((tx) => setSwitchRecord(tx, { asked: { stateHash: "x", staffUserId: keeper.id, expiresAt: new Date(Date.now() + HOUR).toISOString(), fromRealmId: MONEY_REALM } }));
    expect(await staff()).toMatchObject({ ok: false, errors: [expect.stringContaining("QuickBooks needs an Admin to connect it, or a change of company is under way.")] });
    expect(await renderPage(StoreItemsPage, { searchParams: {} })).toContain("QuickBooks needs an Admin to connect it, or a change of company is under way.");
    expect(await db.delete(setting).where(eq(setting.key, SWITCH_KEY)).returning()).toHaveLength(1);
    await db.delete(qboStoreItem);
    // Staff's own read works, and ends the failure: what stands in the way is said.
    expect(await staff()).toEqual({ ok: true, message: "Read 2 items from QuickBooks that can be sold. The store hasn't moved." });
    const blocked = await renderPage(StoreItemsPage, { searchParams: {} });
    expect(blocked).toContain("Moving now would leave families with no items");
    expect(blocked).not.toContain("The last read of QuickBooks didn&#x27;t work");
    expect(blocked).not.toContain("Would be hidden by the move"); // nothing can move, so nothing is said to be hidden by it
    stub.failItems = true;
    expect((await staff()).ok).toBe(false);
    const failed = await renderPage(StoreItemsPage, { searchParams: {} });
    expect(failed).toContain("The last read of QuickBooks didn&#x27;t work");
    expect(failed).toContain("The items couldn&#x27;t be read from QuickBooks or saved. What would move may be out of date.");
    expect(failed).toContain("Moving now would leave families with no items"); // and still what to do first
  });

  it("shows staff just what the move would do, by the move's own rule, only once a whole list has been read", async () => {
    const second = await seedStoreItem({ name: "Second tee", place: 7, options: [{ name: "One size", priceCents: 1500 }] });
    await link(second.itemId, "71"); // shares the first one's product
    const scarf = await seedStoreItem({ name: "Old scarf", shown: false, place: 9, options: [{ name: "One size", priceCents: 700 }] });
    const pin = await seedStoreItem({ name: "Band pin", place: 4, options: [{ name: "One size", priceCents: 300 }] });
    await link(pin.itemId, "73");
    stub.items.push(ITEM("73", "Pin sales", { Description: "Enamel, one inch.", FullyQualifiedName: "Pins:Pin sales" }));
    expect(await movePlan(quickbooks)).toBeNull(); // the list kept has no prices yet
    asStaff(keeper);
    const before = await renderPage(StoreItemsPage, { searchParams: {} });
    expect(before).toContain("Press Read items from QuickBooks to see what would move.");
    expect(before).not.toContain("Review moving this store");
    stub.items.find((i) => i.Id === "72")!.UnitPrice = 0;
    const seen = await look();
    const plan = (await movePlan(quickbooks))!;
    expect(plan.digest).toBe(seen);
    expect(Object.fromEntries(plan.rows.map((x) => [x.id, [x.outcome, x.productName, x.unsold, x.takenBy, x.theirWords]]))).toEqual({
      [tee.itemId]: ["moves", "Spirit wear sales", null, null, null], [cap.itemId]: ["cant_be_sold", "Fundraiser sales", "price", null, null],
      [lone.itemId]: ["no_product", null, null, null, null], [second.itemId]: ["shared", "Spirit wear sales", null, "Band T-shirt", null],
      [scarf.itemId]: ["no_product", null, null, null, null], [pin.itemId]: ["moves", "Pin sales", null, null, "Enamel, one inch."],
    });
    const html = await renderPage(StoreItemsPage, { searchParams: {} });
    expect(html).toContain(REVIEW);
    const review = await renderPage(MoveStorePage);
    for (const words of ["Back to Store items", "2 items will move", "New name, from its product: Spirit wear sales", "New name, from its product: Pin sales (in Pins)", "names come from QuickBooks and can only be changed there", "families will read the one in QuickBooks: “Enamel, one inch.”",
      "3 items will be hidden", "Its product, Fundraiser sales, has no price in QuickBooks", "Its product, Spirit wear sales, goes to Band T-shirt", "No QuickBooks product",
      "1 item already hidden will be left behind", "Items left behind can&#x27;t be linked later", "2 items will move and 3 will be hidden. This happens at once and can&#x27;t be undone.", "The move can&#x27;t be undone, and once you press the button, the store may move even if you leave this page. To check, come back and reload the page.", "Move this store and hide 3 items"]) expect(review, words).toContain(words);
    expect(html.match(/Would be hidden by the move/g)).toHaveLength(3);
    const shown = (await db.select().from(storeItem).where(eq(storeItem.shown, true))).map((i) => i.id);
    expect(await press(seen)).toMatchObject({ ok: true, moved: true });
    const still = new Set((await db.select().from(storeItem).where(eq(storeItem.shown, true))).map((i) => i.id));
    expect(new Set(shown.filter((id) => !still.has(id)))).toEqual(new Set([cap.itemId, lone.itemId, second.itemId]));
    expect((await shownItems(await storeWhere())).map((i) => [i.name, i.description])).toEqual([["Spirit wear sales", "Soft, in the club's blue."], ["Pin sales", "Enamel, one inch."]]);
  });

  it("says each way a read can end in its own words", () => {
    expect(["not_ready", "busy", "read_again", "cut_off", "moved", "read_failed", "threw", null].map((w) => failedWords(w, "QuickBooks"))).toEqual([
      "QuickBooks needs an Admin to connect it, or a change of company is under way.",
      ...Array(3).fill("The read of QuickBooks couldn't be finished just then."),
      "Another QuickBooks company was connected while the items were being read.",
      ...Array(3).fill("The items couldn't be read from QuickBooks or saved.")]);
  });

  it("leaves a store where staff chose it to be while the press's read was under way", async () => {
    stub.beforeItemsAnswer = async () => { stub.beforeItemsAnswer = null; expect((await setStoreWhere("none", op("Settings.Store.ReadWrite"))).ok).toBe(true); return stub.items; };
    await move();
    expect(await where()).toEqual({ where: "none" });
    expect((await itemRow(tee.itemId)).source).toBe("portal");
  });

  it("another company connected while QuickBooks answers moves nothing, and its clear takes the old company's links", async () => {
    const other = "9130000000000999";
    stub.beforeItemsAnswer = async () => {
      stub.beforeItemsAnswer = null;
      await clearRosterOfOtherCompany(other, { actor: { door: "system", id: null, label: "test" }, ip: null });
      await db.update(qboConnection).set({ realmId: other });
      await db.transaction((tx) => setRosterSource(tx, other));
      return stub.items;
    };
    expect((await move()).ok).toBe(false);
    expect(await where()).toEqual({ where: "portal" });
    expect(await db.select().from(qboStoreItem)).toEqual([]);
    // The new company's read ties none of them, so it would empty the store: the press is refused, and no job moves it.
    await runStoreJob(new Date(Date.now() + HOUR));
    expect(await move()).toMatchObject({ ok: true, refused: "would_be_empty" });
    await db.update(storeItem).set({ shown: false });
    await runStoreJob(new Date(Date.now() + 30 * HOUR));
    expect(await move()).toMatchObject({ ok: true, refused: "none_would_move" });
    expect(await where()).toEqual({ where: "portal" });
    await db.update(storeItem).set({ shown: true });
    expect((await shownItems(await storeWhere())).map((i) => i.name)).toEqual(["Band T-shirt", "Club cap", "Car magnet"]);
  });

  it("a link of another company ties nothing", async () => {
    await db.delete(qboStoreItem);
    await link(tee.itemId, "71", "9130000000000999");
    expect(await move()).toMatchObject({ refused: "would_be_empty" });
  });
});

describe("what happens after QuickBooks answers and before the store is saved", () => {
  it.each([
    ["it is disconnected", async () => { await db.update(qboConnection).set({ realmId: null, refreshTokenCiphertext: null, accessTokenCiphertext: null }); }],
    ["only an Admin can mend the connection", async () => { await db.update(qboConnection).set({ lastError: "Intuit no longer accepts this connection. Connect QuickBooks again. (invalid_grant)" }); }],
    ["another company is connected and its clear hasn't run", async () => {
      await db.update(qboConnection).set({ realmId: "9130000000000999" });
      await db.transaction((tx) => setSwitchRecord(tx, { stored: { fromRealmId: MONEY_REALM, toRealmId: "9130000000000999", staffUserId: keeper.id, at: new Date().toISOString() } }));
    }],
    ["a change of company is asked for", async () => {
      await db.transaction((tx) => setSwitchRecord(tx, { asked: { stateHash: "x", staffUserId: keeper.id, expiresAt: new Date(Date.now() + HOUR).toISOString(), fromRealmId: MONEY_REALM } }));
    }],
  ])("nothing moves when %s", async (_what, then) => {
    const was = await everything();
    expect(await moveAfter(then)).toEqual({ ok: false, why: "not_ready" });
    expect(await everything()).toBe(was);
    expect(await moves()).toEqual([]);
  });

  it("a change of company asked for and left holds it up only until it runs out", async () => {
    await db.transaction((tx) => setSwitchRecord(tx, { asked: { stateHash: "x", staffUserId: keeper.id, expiresAt: new Date(Date.now() - 1000).toISOString(), fromRealmId: MONEY_REALM } }));
    expect(await move()).toMatchObject({ ok: true, moved: true });
  });

  it("a newer list that says a product can't be sold, or now can, moves nothing until a read agrees with it", async () => {
    const was = await everything();
    const newer = () => readItems({ reason: "staff", actor: actor(), ip: null });
    const product = stub.items.find((i) => i.Id === "72")!;
    expect(await moveAfter(async () => { product.UnitPrice = 0; expect((await newer()).ok).toBe(true); })).toEqual({ ok: false, why: "read_again" });
    expect(await everything()).toBe(was);
    expect(await moveAfter(async () => { product.UnitPrice = 12; expect((await newer()).ok).toBe(true); })).toEqual({ ok: false, why: "read_again" });
    expect(await everything()).toBe(was);
    // Nor does one that says there is nothing at all to sell wait a day for it.
    for (const i of stub.items) i.UnitPrice = 0;
    expect(await moveAfter(async () => { for (const i of stub.items) i.UnitPrice = 10; expect((await newer()).ok).toBe(true); })).toEqual({ ok: false, why: "read_again" });
    expect(await move()).toMatchObject({ ok: true, moved: true });
    expect(await itemRow(cap.itemId)).toMatchObject({ sourceId: "72" });
  });

  it("holds nothing a family needs while it waits for a roster read, gives up in seconds, and a later press moves it", async () => {
    asParent(a.identity);
    expect((await addToBagAction(cap.itemId, [{ optionId: cap.optionIds[0]!, quantity: 1 }], "family")).ok).toBe(true);
    const stamp = (await myBag(a.identity.familyId, await storeWhere())).stamp;
    let release!: () => void, began!: () => void;
    const gate = new Promise<void>((r) => { release = r; }), held = new Promise<void>((r) => { began = r; });
    let refresh: Promise<void> | undefined, bought: Awaited<ReturnType<typeof checkoutBag>> | undefined, took = 0;
    const r = await moveAfter(async () => {
      refresh = db.transaction(async (tx) => { await tx.execute(sql`select pg_advisory_xact_lock(${ROSTER_LOCK})`); began(); await gate; }); // as a roster read holds it
      await held;
      setTimeout(() => { // while the move waits
        const at = Date.now();
        void checkoutBag({ familyId: a.identity.familyId, parentId: a.identity.parentId, email: a.spec.parent.email, ip: null }, stamp).then((x) => { bought = x; took = Date.now() - at; });
      }, 1000);
    });
    expect(r).toEqual({ ok: false, why: "busy" });
    const [placed] = await db.select().from(storeOrder); // placed while the roster lock was still held
    expect(placed).toBeDefined();
    release();
    await refresh;
    await vi.waitFor(() => expect(bought).toBeDefined(), { timeout: 20_000 });
    expect(bought!.ok).toBe(true);
    expect(took).toBeLessThan(20_000);
    expect(await move()).toMatchObject({ ok: true, moved: true });
  }, 60_000);

  it("never takes the place of turning QuickBooks off: with one queued before its save, off is what happens and nothing moves", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let refresh!: Promise<void>, off!: ReturnType<typeof turnOffAccounting>;
    const r = await moveAfter(async () => {
      let began!: () => void;
      const held = new Promise<void>((x) => { began = x; });
      refresh = db.transaction(async (tx) => { await tx.execute(sql`select pg_advisory_xact_lock(${ROSTER_LOCK})`); began(); await gate; });
      await held;
      off = turnOffAccounting("quickbooks", { payments: "none", acknowledged: true, drawnFor: null }, { actor: actor(), ip: null });
      await vi.waitFor(async () => { // it is waiting for the lock, so it is ahead of the move
        const [w] = await db.execute<{ n: number }>(sql`select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted and database = (select oid from pg_database where datname = current_database())`);
        expect(w!.n).toBe(1);
      }, { timeout: 10_000 });
      setTimeout(release, 1500);
    });
    await refresh;
    expect(await off).toMatchObject({ ok: true });
    expect(r).not.toHaveProperty("moved");
    expect(await where()).toEqual({ where: "portal" });
    expect(await moves()).toEqual([]);
    expect((await db.select().from(setting).where(eq(setting.key, PLUGINS_ON_KEY)))[0]!.value).toEqual([]);
  }, 60_000);

  it("and a choice in Store settings at the same moment end in one or the other, never both", async () => {
    const seen = await look();
    const [, chose] = await Promise.all([press(seen), setStoreWhere("none", op("Settings.Store.ReadWrite"))]);
    const all = (await moves()).map((m) => (m.after as { where: string }).where);
    expect(chose.ok).toBe(true);
    // Chosen first, it never moved; moved first, the choice is the last word. The club's choice always stands.
    expect(await where()).toEqual({ where: "none" });
    expect([["none"], ["quickbooks", "none"]]).toContainEqual(all);
    await move();
    expect(await where()).toEqual({ where: "none" });
  });
});

describe("the move", () => {
  it("keeps each tied item's row, orders, bag, sizes, prices, stock, holds, photo, description, place and Shown, hides the rest, and keeps the links", async () => {
    const order = await buy(a, tee.itemId, tee.optionIds[0]!, 2);
    expect(order.ok).toBe(true);
    asParent(a.identity);
    expect((await addToBagAction(tee.itemId, [{ optionId: tee.optionIds[1]!, quantity: 1 }], "family")).ok).toBe(true);
    const sizes = await db.select().from(storeOption).orderBy(asc(storeOption.id));
    const orders = JSON.stringify([await db.select().from(storeOrder), await db.select().from(qboStoreInvoice), await db.execute(sql`select * from store_order_line`), await db.select().from(storeBagLine)]);
    const links = await db.select().from(qboStoreItem).orderBy(asc(qboStoreItem.itemId));
    const hiddenOne = await seedStoreItem({ name: "Old scarf", shown: false, place: 9, options: [{ name: "One size", priceCents: 700 }] });
    await link(hiddenOne.itemId, "90");
    stub.items.push(ITEM("90", "Scarf sales"));
    const [photo] = await db.insert(storePhoto).values({ type: "png", size: 3, bytes: Buffer.from([1, 2, 3]) }).returning({ id: storePhoto.id });
    await db.update(storeItem).set({ photoId: photo!.id }).where(eq(storeItem.id, tee.itemId));
    const was = await itemRow(tee.itemId);
    expect(was.photoId).not.toBeNull();

    expect((await move()).ok).toBe(true);
    expect(await itemRow(tee.itemId)).toMatchObject({ source: "quickbooks", sourceId: "71", ownSizes: true, ownDescription: "Soft, in the club's blue.", place: was.place, shown: true, photoId: was.photoId, goneAt: null });
    expect((await db.select().from(storeOption).orderBy(asc(storeOption.id))).filter((o) => sizes.some((s) => s.id === o.id))).toEqual(sizes);
    expect(JSON.stringify([await db.select().from(storeOrder), await db.select().from(qboStoreInvoice), await db.execute(sql`select * from store_order_line`), await db.select().from(storeBagLine)])).toBe(orders);
    expect(await itemRow(hiddenOne.itemId)).toMatchObject({ source: "quickbooks", sourceId: "90", shown: false });
    expect(await itemRow(lone.itemId)).toMatchObject({ source: "portal", shown: false, goneAt: null });
    expect((await db.select().from(qboStoreItem).orderBy(asc(qboStoreItem.itemId))).filter((l) => l.itemId !== hiddenOne.itemId)).toEqual(links);
    const [audit] = await moves();
    expect(audit).toMatchObject({ before: { where: "portal" }, after: { where: "quickbooks", why: "qbo_native", moved: 3, needOwnItem: 1, shared: 0, cantBeSold: 0, hidden: 1 } });
    // What each was is kept there: its name, which the same save makes QuickBooks', and whether families saw it.
    expect((await itemRow(tee.itemId)).name).toBe("Spirit wear sales");
    expect((audit!.after as { items: unknown[] }).items).toEqual(expect.arrayContaining([
      { id: tee.itemId, name: "Band T-shirt", shown: true, product: "71", outcome: "moved" },
      { id: hiddenOne.itemId, name: "Old scarf", shown: false, product: "90", outcome: "moved" },
      { id: lone.itemId, name: "Car magnet", shown: true, product: null, outcome: "no_product" }]));
    // Families read the store's own description where there is one, after later reads too; and the sizes keep their
    // typed prices whatever QuickBooks' becomes.
    stub.items.find((i) => i.Id === "71")!.UnitPrice = 33;
    expect((await syncCatalog(quickbooks)).ok).toBe(true);
    expect((await itemRow(tee.itemId)).sourcePriceCents).toBe(3300);
    expect((await db.select().from(storeOption).where(eq(storeOption.itemId, tee.itemId)).orderBy(asc(storeOption.place))).map((o) => [o.priceCents, o.priceFollows])).toEqual([[1800, false], [2000, false]]);
    const seen = (await shownItems(await storeWhere())).find((i) => i.id === tee.itemId)!;
    expect(seen.description).toBe("Soft, in the club's blue.");
    // Its invoice is found and voided after 7 days unpaid, as before, and its stock given back.
    const id = (order as { go: string }).go.split("/").pop()!;
    const [inv] = await db.select().from(qboStoreInvoice).where(eq(qboStoreInvoice.orderId, id));
    expect(inv).toMatchObject({ state: "invoiced" });
    await db.update(storeOrder).set({ createdAt: new Date(Date.now() - 8 * 86_400_000) }).where(eq(storeOrder.id, id));
    await runStoreJob(new Date(Date.now() + HOUR));
    await runStoreJob(new Date(Date.now() + 2 * HOUR));
    expect((await db.select().from(storeOrder).where(eq(storeOrder.id, id)))[0]!.state).toBe("expired");
    expect((await db.select().from(storeOption).where(eq(storeOption.id, tee.optionIds[0]!)))[0]).toMatchObject({ stock: 5, held: 0 });
  });

  it("gives a product two items share to the first in the store's order, shown first, and never points two at it", async () => {
    const hiddenFirst = await seedStoreItem({ name: "A hidden tee", shown: false, place: 0, options: [{ name: "One size", priceCents: 900 }] });
    const later = await seedStoreItem({ name: "Second tee", place: 7, options: [{ name: "One size", priceCents: 1500, stock: 3, held: 1 }] });
    for (const i of [hiddenFirst, later]) await link(i.itemId, "71");
    expect((await move()).ok).toBe(true);
    expect((await db.select().from(storeItem).where(eq(storeItem.sourceId, "71"))).map((i) => i.id)).toEqual([tee.itemId]);
    for (const i of [hiddenFirst, later]) expect(await itemRow(i.itemId)).toMatchObject({ source: "portal", sourceId: null, shown: false, goneAt: null });
    expect((await db.select().from(storeOption).where(eq(storeOption.itemId, later.itemId)))[0]).toMatchObject({ stock: 3, held: 1 });
    asStaff(keeper);
    expect(await renderPage(StoreItemsPage, { searchParams: {} })).toContain("3 items from the portal&#x27;s old store aren&#x27;t linked to QuickBooks");
  });

  it("takes the store's own order as the database puts it, names in mixed case among them, and a name that tidies to nothing can't be sold", async () => {
    const two = [await seedStoreItem({ name: "apple tee", shown: false, place: 50, options: [{ name: "One size", priceCents: 900 }] }),
      await seedStoreItem({ name: "Banana tee", shown: false, place: 50, options: [{ name: "One size", priceCents: 900 }] })];
    for (const t of two) await link(t.itemId, "95");
    const odd = await seedStoreItem({ name: "Odd", shown: false, place: 60, options: [{ name: "One size", priceCents: 900 }] });
    await link(odd.itemId, "96");
    stub.items.push(ITEM("95", "Tee sales"), ITEM("96", "\u200e\u200f"));
    const [first] = await db.select({ id: storeItem.id }).from(storeItem).where(eq(storeItem.place, 50)).orderBy(asc(storeItem.name), asc(storeItem.id));
    expect(await move()).toMatchObject({ ok: true, moved: true });
    expect((await db.select().from(storeItem).where(eq(storeItem.sourceId, "95"))).map((i) => i.id)).toEqual([first!.id]);
    expect(await itemRow(odd.itemId)).toMatchObject({ source: "portal", sourceId: null });
  });

  it.each([
    ["inactive", (i: Record<string, unknown>) => { i.Active = false; }],
    ["missing", () => { stub.items = stub.items.filter((x) => x.Id !== "72"); }],
    ["a bundle", (i: Record<string, unknown>) => { i.Type = "Group"; }],
    ["with no price", (i: Record<string, unknown>) => { i.UnitPrice = undefined; }],
    ["with a price of 0", (i: Record<string, unknown>) => { i.UnitPrice = 0; }],
  ])("keeps an item whose product is %s in this read, hidden, with its stock and link, only once staff have seen it, whatever the stored list said", async (_what, change) => {
    const seen = await look(), was = await everything(); // the stored list says it can be sold
    change(stub.items.find((i) => i.Id === "72")!);
    expect(await press(seen)).toMatchObject({ ok: true, refused: "changed" });
    expect(await everything()).toBe(was);
    expect(await move()).toMatchObject({ ok: true, moved: true });
    expect(await itemRow(cap.itemId)).toMatchObject({ source: "portal", sourceId: null, shown: false, goneAt: null });
    expect((await db.select().from(storeOption).where(eq(storeOption.itemId, cap.itemId)))[0]).toMatchObject({ stock: 10, priceCents: 1200 });
    expect(await db.select().from(qboStoreItem).where(eq(qboStoreItem.itemId, cap.itemId))).toHaveLength(1);
    expect((await moves())[0]!.after).toMatchObject({ cantBeSold: 1 });
  });

  it("a crash in its save changes nothing at all, no read moves it after, and the next press moves it once", async () => {
    const was = await everything(), seen = await look();
    await db.execute(sql`create function br_test_stop() returns trigger language plpgsql as $$ begin raise exception 'stopped'; end $$`);
    await db.execute(sql`create trigger br_test_stop before insert on audit_log for each row when (new.action = 'store.catalog.read') execute function br_test_stop()`); // the last thing the save does
    try {
      expect((await moveStoreNow(quickbooks, actor(), pressOf(seen))).ok).toBe(false);
      expect(await everything()).toBe(was);
      expect(await moves()).toEqual([]);
      expect(await paceState(quickbooks)).toMatchObject({ failed: true, reading: null });
    } finally {
      await db.execute(sql`drop trigger br_test_stop on audit_log`);
      await db.execute(sql`drop function br_test_stop()`);
    }
    expect((await readCatalogWhenDue(quickbooks, new Date(Date.now() + 2 * HOUR), { review: true }))!.ok).toBe(true);
    expect(await everything()).toBe(was);
    await db.execute(sql`update setting set value = value - 'staffAt' where key = 'store.catalog.pace.quickbooks'`);
    expect(await moveStoreNow(quickbooks, actor(), pressOf(seen))).toMatchObject({ ok: true, moved: true });
    expect(await moves()).toHaveLength(1);
  });

  it("the saves of three presses at once move it once", async () => {
    const seen = await look();
    const r = await Promise.all([press(seen), press(seen), press(seen)]);
    expect(r.every((x) => x.ok)).toBe(true);
    expect(await moves()).toHaveLength(1);
    expect(await where()).toEqual({ where: "quickbooks" });
  });

  it("an order placed just before the move, not yet invoiced, still finds its product, on an item that moved and one that stayed", async () => {
    const second = await seedStoreItem({ name: "Second tee", place: 8, options: [{ name: "One size", priceCents: 1500, stock: 3 }] });
    await link(second.itemId, "71"); // shares the first one's product, so it stays the portal's
    const placed: { id: string; go: (o: Parameters<typeof beginStoreCheckout>[0]) => ReturnType<typeof beginStoreCheckout> }[] = [];
    const slot = quickbooks.slots["store.checkout"];
    const begin = vi.spyOn(slot, "begin").mockImplementation(async (o) => { // between its own transaction and its invoice
      await move();
      placed.push({ id: o.reference, go: beginStoreCheckout });
      return beginStoreCheckout(o);
    });
    try {
      asParent(a.identity);
      expect((await addToBagAction(second.itemId, [{ optionId: second.optionIds[0]!, quantity: 1 }], "family")).ok).toBe(true);
      const r = await buy(a, tee.itemId, tee.optionIds[0]!);
      expect(r.ok).toBe(true);
    } finally { begin.mockRestore(); }
    expect(await where()).toEqual({ where: "quickbooks" });
    expect(await itemRow(second.itemId)).toMatchObject({ source: "portal", shown: false });
    expect((await db.select().from(qboStoreInvoice)).map((i) => [i.orderId, i.state])).toEqual([[placed[0]!.id, "invoiced"]]);
  });

  it("run beside a checkout, an item edit and a Hide, leaves each wholly done or wholly not, and moves only what staff were shown", async () => {
    const b = await seedSignedInParent(CHENOWETH);
    asParent(b.identity);
    expect((await addToBagAction(cap.itemId, [{ optionId: cap.optionIds[0]!, quantity: 2 }], "family")).ok).toBe(true);
    expect((await addToBagAction(lone.itemId, [{ optionId: lone.optionIds[0]!, quantity: 1 }], "family")).ok).toBe(true);
    const stamp = (await myBag(b.identity.familyId, await storeWhere())).stamp;
    const input = { name: "Band tee, new name", description: "Edited", photo: null, product: "71",
      sizes: [{ id: tee.optionIds[0]!, name: "Youth M", price: "19", stock: "5", stockWas: "5" }, { id: tee.optionIds[1]!, name: "Adult L", price: "20", stock: "", stockWas: "" }] };
    const seen = await look();
    const [moved, bought, edited] = await Promise.all([
      press(seen), checkoutBag({ familyId: b.identity.familyId, parentId: b.identity.parentId, email: b.spec.parent.email, ip: null }, stamp),
      saveItem(tee.itemId, input, keeper.id, op()), setItemShown(lone.itemId, false, op()),
    ]);
    expect(moved.ok).toBe(true);
    if (!("moved" in moved)) { // the edit or the Hide came first, so it isn't what staff were shown: nothing moved until they look again
      expect(moved).toMatchObject({ refused: "changed" });
      expect(await where()).toEqual({ where: "portal" });
      expect(await moves()).toEqual([]);
      expect(await move()).toMatchObject({ ok: true, moved: true });
    }
    const [held] = await db.select().from(storeOption).where(eq(storeOption.id, cap.optionIds[0]!));
    const orders = await db.select().from(storeOrder);
    // Either the whole order, holding its pieces, or nothing of it: never half.
    expect(orders.length).toBe(bought.ok ? 1 : 0);
    expect(held!.held).toBe(bought.ok ? 2 : 0);
    const t = await itemRow(tee.itemId);
    expect(t).toMatchObject({ source: "quickbooks", sourceId: "71" });
    expect(t.ownDescription).toBe(edited.ok ? "Edited" : "Soft, in the club's blue.");
    expect((await db.select().from(storeOption).where(eq(storeOption.id, tee.optionIds[0]!)))[0]!.priceCents).toBe(edited.ok ? 1900 : 1800);
    expect(await itemRow(lone.itemId)).toMatchObject({ source: "portal", shown: false });
  });

  it("waits for a checkout that has begun, and one that begins after it finds the store moved", async () => {
    asParent(a.identity);
    expect((await addToBagAction(lone.itemId, [{ optionId: lone.optionIds[0]!, quantity: 1 }], "family")).ok).toBe(true);
    const stamp = (await myBag(a.identity.familyId, await storeWhere())).stamp;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let began!: () => void;
    const held = new Promise<void>((r) => { began = r; });
    const checkout = db.transaction(async (tx) => { // a checkout's first lock, held
      await tx.execute(sql`select 1 from setting where key = 'store.where' for share`);
      began();
      await gate;
    });
    await held;
    let done = false;
    const seen = await look();
    const moving = press(seen).then((r) => { done = true; return r; });
    await new Promise((r) => setTimeout(r, 1500));
    expect(done).toBe(false);
    expect(await where()).toEqual({ where: "portal" });
    release();
    await checkout;
    expect(await moving).toMatchObject({ ok: true, moved: true });
    // A bag of what the move hid is kept, and can't be checked out.
    expect((await checkoutBag({ familyId: a.identity.familyId, parentId: a.identity.parentId, email: a.spec.parent.email, ip: null }, stamp)).ok).toBe(false);
    expect(await db.select().from(storeOrder)).toEqual([]);
    expect(await db.select().from(storeBagLine)).toHaveLength(1);
  });

  it("a change of company after it ends the moved items for their orders, clears the links, and leaves the store in QuickBooks", async () => {
    expect((await buy(a, tee.itemId, tee.optionIds[0]!)).ok).toBe(true);
    expect((await move()).ok).toBe(true);
    await clearRosterOfOtherCompany("9130000000000999", { actor: { door: "system", id: null, label: "test" }, ip: null });
    expect(await itemRow(tee.itemId)).toMatchObject({ sourceId: `ended-${tee.itemId}`, shown: false });
    expect(await db.select().from(qboStoreItem)).toEqual([]);
    expect(await db.select().from(storeOrder)).toHaveLength(1);
    expect(await where()).toEqual({ where: "quickbooks" });
  });

  it("leaves no way back by the setting alone (the older code isn't run here): the portal's store has no shown item", async () => {
    expect((await move()).ok).toBe(true);
    // main's storeWhere() knows "portal", "none" and a store plugin's key; "quickbooks" is none of them (kind accounting).
    expect(await where()).toEqual({ where: "quickbooks" });
    expect((await db.select().from(setting).where(eq(setting.key, PLUGINS_ON_KEY)))[0]!.value).toEqual(["quickbooks"]);
    // Its items would be read by `source = 'portal'`: only those that didn't move, hidden. Setting store.where back by
    // hand would show an empty store, whatever the links say.
    const portal = await db.select().from(storeItem).where(eq(storeItem.source, "portal"));
    expect(portal.map((i) => [i.id, i.shown])).toEqual([[lone.itemId, false]]);
    expect(await db.select().from(qboStoreItem)).toHaveLength(2);
  });
});

describe("Read items from QuickBooks' limit", () => {
  const itemReads = () => stub.apiCalls().filter((c) => /from Item\b/.test(c.query.get("query") ?? "")).length;
  beforeEach(async () => { await move(); asStaff(keeper); });

  it("makes one read for two presses at once, and says when it can be pressed again, whether it worked or not", async () => {
    const from = itemReads();
    const both = await Promise.all([readItemsAction(), readItemsAction()]);
    expect(itemReads()).toBe(from + 1);
    const refused = both.filter((r) => r.ok && "status" in r && r.status === "waiting") as { message: string }[];
    expect(refused).toHaveLength(1);
    expect(refused[0]!.message).toMatch(/^(QuickBooks is being read already\. Reload the page in a minute to see its items\.|The last read of the items began less than a minute ago\. You can read them again in \d+ seconds?\.)$/);
    const again = await readItemsAction();
    expect(again).toMatchObject({ ok: true, status: "waiting", message: expect.stringMatching(/^The last read of the items began less than a minute ago\. You can read them again in \d+ seconds?\.$/) });
    expect(itemReads()).toBe(from + 1);
    // A minute after it began it may be pressed; one that fails counts as well.
    const minuteAgo = () => db.execute(sql`update setting set value = value || jsonb_build_object('staffAt', to_char((clock_timestamp() - interval '61 seconds') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) where key = 'store.catalog.pace.quickbooks'`);
    await minuteAgo();
    stub.failItems = true;
    expect((await readItemsAction()).ok).toBe(false);
    const failed = itemReads();
    expect(await readItemsAction()).toMatchObject({ ok: true, status: "waiting" });
    expect(itemReads()).toBe(failed);
    await minuteAgo();
    stub.failItems = false;
    expect((await readItemsAction()).ok).toBe(true);
  });

  it("shares the one read with the worker, both ways", async () => {
    let during: unknown;
    stub.beforeItemsAnswer = async () => { stub.beforeItemsAnswer = null; during = await readItemsAction(); return stub.items; };
    await db.delete(setting).where(eq(setting.key, "store.catalog.pace.quickbooks"));
    expect((await readCatalogWhenDue(quickbooks, new Date()))!.ok).toBe(true);
    expect(during).toMatchObject({ ok: true, status: "waiting", message: "QuickBooks is being read already. Reload the page in a minute to see its items." });
    let worker: unknown = "not asked";
    stub.beforeItemsAnswer = async () => { stub.beforeItemsAnswer = null; worker = await readCatalogWhenDue(quickbooks, new Date(Date.now() + 48 * HOUR)); return stub.items; };
    expect((await readItemsAction()).ok).toBe(true);
    expect(worker).toBeNull();
  });

  const keep = (value: Record<string, unknown>) => db.insert(setting).values({ key: "store.catalog.pace.quickbooks", value: { scope: MONEY_REALM, triedAt: "2026-01-01T00:00:00Z", failures: 1, failed: false, okAt: null, ...value } })
    .onConflictDoUpdate({ target: setting.key, set: { value: { scope: MONEY_REALM, triedAt: "2026-01-01T00:00:00Z", failures: 1, failed: false, okAt: null, ...value } } });
  const inMs = (ms: number) => new Date(Date.now() + ms).toISOString();

  it("clears by itself after a crash: five minutes at most", async () => {
    await keep({ reading: { id: "stopped", until: inMs(2 * MIN) } });
    const from = itemReads();
    expect(await readItemsAction()).toMatchObject({ ok: true, status: "waiting" });
    expect(await readCatalogWhenDue(quickbooks, new Date())).toBeNull();
    expect(itemReads()).toBe(from);
    await keep({ reading: { id: "stopped", until: inMs(-1000) } });
    expect((await readCatalogWhenDue(quickbooks, new Date()))!.ok).toBe(true);
    expect((await paceState(quickbooks))!.reading).toBeNull();
  });

  it("a clock put back, a little or a lot, never lets a read past either limit, and never holds it longer than its own time", async () => {
    const from = itemReads();
    for (const by of [10_000, 3 * HOUR]) {
      await keep({ reading: { id: "x", until: inMs(5 * MIN + by) }, staffAt: inMs(by) });
      expect(await readItemsAction()).toMatchObject({ ok: true, status: "waiting" });
      const now = (await paceState(quickbooks))!;
      expect(Date.parse(now.reading!.until) - Date.now()).toBeLessThanOrEqual(5 * MIN + 5000);
      await keep({ reading: null, staffAt: inMs(by) });
      const r = (await readItemsAction()) as { message: string };
      expect(Number(/in (\d+) second/.exec(r.message)![1])).toBeLessThanOrEqual(60);
      expect(Date.parse((await paceState(quickbooks))!.staffAt!)).toBeLessThanOrEqual(Date.now() + 5000);
    }
    expect(itemReads()).toBe(from);
  });

  it("takes a state from before the limit, and one it can't read, without stopping the button", async () => {
    for (const value of [{}, { staffAt: "garbage", reading: "x" }, { reading: { id: "x", until: "garbage" } }]) {
      await keep(value);
      expect(await readItemsAction()).toMatchObject({ ok: true });
      expect((await paceState(quickbooks))!.reading).toBeNull();
    }
  });

  it("saves nothing of a read that was cut off", async () => {
    const was = await everything();
    stub.items[0]!.UnitPrice = 77;
    const cut = new AbortController();
    const catalog = quickbooks.slots["store.catalog"], real = catalog.read;
    const spy = vi.spyOn(catalog, "read").mockImplementation(async (o) => { const items = await real(o); cut.abort(); return items; });
    try { expect(await syncCatalog(quickbooks, undefined, { signal: cut.signal })).toEqual({ ok: false, why: "cut_off" }); } finally { spy.mockRestore(); }
    expect(await everything()).toBe(was);
  });
});

describe("a store chosen by hand after a read of the portal's", () => {
  it("is read at the job's next run, not a day later", async () => {
    for (const i of stub.items) i.UnitPrice = 0;
    stub.items.push(ITEM("73", "Raffle"));
    await runStoreJob(new Date(START));
    await runStoreJob(new Date(START + HOUR));
    expect((await setStoreWhere("quickbooks", op("Settings.Store.ReadWrite"))).ok).toBe(true);
    await runStoreJob(new Date(START + HOUR + 15 * MIN));
    expect((await db.select().from(storeItem).where(eq(storeItem.source, "quickbooks"))).map((i) => i.name)).toEqual(["Raffle"]);
  });
});

describe("no read but staff's confirmed press moves the store", () => {
  const product = async (id: string, value: string | null, name: string) => {
    const [size] = await db.select().from(storeOption).where(eq(storeOption.itemId, id));
    const stock = size!.stock === null ? "" : String(size!.stock);
    return saveItem(id, { name, description: "", photo: null, product: value, sizes: [{ id: size!.id, name: size!.name, price: String(size!.priceCents / 100), stock, stockWas: stock }] }, keeper.id, op());
  };
  const itemReads = () => stub.apiCalls().filter((c) => /from Item\b/.test(c.query.get("query") ?? "")).length;

  it("for 30 days with every item matched and nobody pressing, though it could be moved, reading once a day", async () => {
    stub.items.push(ITEM("73", "Magnet sales"));
    await link(lone.itemId, "73");
    const was = await everything(), from = stub.apiCalls().length;
    for (let t = 0; t < 30 * 24; t++) await runStoreJob(new Date(START + t * HOUR));
    expect(itemReads()).toBe(30);
    expect(stub.apiCalls().length - from).toBe(90); // the items, accounts and preferences, once a day each
    expect(await everything()).toBe(was);
    expect((await movePlan(quickbooks))!.rows.map((x) => x.outcome)).toEqual(["moves", "moves", "moves"]);
    expect(await moves()).toEqual([]);
    expect(await payWayOf(await storeWhere())).toMatchObject({ kind: "accounting" });
    expect((await buy(a, tee.itemId, tee.optionIds[0]!)).ok).toBe(true); // and families pay by invoice as before
    expect(await db.select().from(qboStoreInvoice)).toMatchObject([{ state: "invoiced" }]);
  }, 180_000);

  it("after failed reads or a plain press of Read items, and the press then moves it", async () => {
    const was = await everything();
    stub.failItems = true;
    for (let t = 0; t < 5; t++) await runStoreJob(new Date(START + t * HOUR));
    stub.failItems = false;
    for (let t = 5; t < 40; t++) await runStoreJob(new Date(START + t * HOUR));
    asStaff(keeper);
    expect(await readItemsAction()).toEqual({ ok: true, message: "Read 2 items from QuickBooks that can be sold. The store hasn't moved." });
    expect(await everything()).toBe(was);
    expect(await moves()).toEqual([]);
    expect(await move()).toMatchObject({ ok: true, moved: true });
  }, 60_000);

  it("after a change of company whose products its items are tied to, until staff confirm it", async () => {
    await runStoreJob(new Date(START));
    const other = "9130000000000999";
    await clearRosterOfOtherCompany(other, { actor: { door: "system", id: null, label: "test" }, ip: null });
    await db.update(qboConnection).set({ realmId: other });
    await db.transaction((tx) => setRosterSource(tx, other));
    await link(tee.itemId, "71", other);
    await link(cap.itemId, "72", other);
    const from = itemReads(), was = await everything();
    for (const t of [0.25, 24.5, 25, 49]) await runStoreJob(new Date(START + t * HOUR));
    expect(itemReads() - from).toBe(3); // the new company's at once, then daily
    expect((await movePlan(quickbooks))!.blocked).toBeNull(); // it could be moved
    expect(await everything()).toBe(was);
    expect(await move()).toMatchObject({ ok: true, moved: true });
  });

  it("a store with no items, until staff confirm it", async () => {
    await db.delete(qboStoreItem);
    await db.delete(storeOption);
    await db.delete(storeItem);
    for (let t = 0; t < 3; t++) await runStoreJob(new Date(START + t * 25 * HOUR));
    expect(await where()).toEqual({ where: "portal" });
    asStaff(keeper);
    expect(await renderPage(MoveStorePage)).toContain("There are no items to move.");
    expect(await move()).toMatchObject({ ok: true, moved: true });
    expect(await where()).toEqual({ where: "quickbooks" });
    expect((await db.select().from(storeItem)).map((i) => [i.source, i.shown])).toEqual([["quickbooks", false], ["quickbooks", false]]);
  });

  it("while staff choose products one at a time (case A), nor with every item hidden meanwhile (case B)", async () => {
    await db.delete(qboStoreItem);
    await runStoreJob(new Date(START));
    expect((await movePlan(quickbooks))!.blocked).toBe("would_be_empty");
    expect((await product(cap.itemId, "72", "Club cap")).ok).toBe(true);
    const was = await everything();
    for (const t of [24, 25, 49, 73]) await runStoreJob(new Date(START + t * HOUR));
    expect(await everything()).toBe(was);
    // Staff are shown the two it would hide before they choose.
    expect((await movePlan(quickbooks))!.rows.map((x) => [x.name, x.outcome])).toEqual([["Band T-shirt", "no_product"], ["Club cap", "moves"], ["Car magnet", "no_product"]]);
    expect((await product(cap.itemId, null, "Club cap")).ok).toBe(true);
    await db.update(storeItem).set({ shown: false });
    const hidden = await everything();
    for (const t of [97, 121]) await runStoreJob(new Date(START + t * HOUR));
    expect(await move()).toMatchObject({ ok: true, refused: "none_would_move" });
    expect(await everything()).toBe(hidden);
    asStaff(keeper);
    const html = await renderPage(StoreItemsPage, { searchParams: {} });
    expect(html).toContain("None of your items would move, so first choose a priced QuickBooks product for at least one");
    expect(html).not.toContain("Review moving this store");
    expect(await pressMove((await movePlan(quickbooks))!.digest)).toEqual({ ok: false, errors: ["Nothing moved. None of your items would move, so first choose a priced QuickBooks product for at least one, with Change this item."] });
    expect(await everything()).toBe(hidden);
  });

  it("with a background read under way when staff press: the press asks nothing and nothing moves, then or after", async () => {
    const seen = await look(), was = await everything();
    asStaff(keeper);
    let pressed: unknown;
    stub.beforeItemsAnswer = async () => { stub.beforeItemsAnswer = null; pressed = await pressMove(seen); return stub.items; };
    const from = itemReads();
    expect(await runStoreJob(new Date(START))).toEqual({ ok: true });
    expect(pressed).toEqual({ ok: true, status: "waiting", message: "QuickBooks is being read already, so we can't tell yet whether the store will move. Reload the page in a minute to check, though it can take a few minutes." });
    expect(itemReads()).toBe(from + 1);
    expect(await everything()).toBe(was);
    expect(await pressMove(seen)).toEqual({ ok: true, message: "The store is in QuickBooks now. Check which items families see." });
  });
});

/** What an earlier build kept of the move in `store.books_move`: nothing reads it any more. */
const KEPT_BEFORE: [string, Record<string, string> | null][] = [
  ["no choice kept", null], ["an old `left` kept", { state: "left", why: "books_turned_on", at: "2026-12-01T12:00:00Z" }], ["an old `moved` kept", { state: "moved", at: "2026-12-01T12:00:00Z" }],
  ["an old `waits` kept", { state: "waits", why: "would_be_empty", at: "2026-11-30T12:00:00Z" }],
];
const keepBefore = (value: Record<string, string>) => db.insert(setting).values({ key: "store.books_move", value }).onConflictDoUpdate({ target: setting.key, set: { value } });
const turnOff = async () => { expect(await turnOffAccounting("quickbooks", { payments: "none", acknowledged: true, drawnFor: null }, { actor: actor(), ip: null })).toMatchObject({ ok: true }); };
const turnOn = async () => { expect((await turnOnAccounting("quickbooks", { actor: actor(), ip: null })).ok).toBe(true); };
/** Connected again, as its setup does after it is turned on. */
const reconnect = async () => { await db.delete(qboConnection); await connectCompany(stub); };
const choose = async (place: string) => { expect(await setStoreWhere(place, op("Settings.Store.ReadWrite"))).toMatchObject({ ok: true }); };

describe("the move is offered whatever the club did before (the owner's decisions of 2026-11-30 and 2026-12-17)", () => {
  const BEFORE: [string, () => Promise<unknown>][] = [
    ["QuickBooks was first turned on after the store was set up", async () => { await accountingOff(); await db.delete(qboConnection); await turnOn(); }],
    ["QuickBooks was turned off and on again", async () => { await turnOff(); await turnOn(); }],
    ["a reopened setup turned QuickBooks on", async () => {
      const { saveSetupBooks } = await import("@/lib/setup/books");
      await accountingOff();
      await updateSetupState({ status: "open", books: "quickbooks" });
      expect(await saveSetupBooks({ books: "quickbooks" }, null)).toBe(true);
      await updateSetupState({ status: "finished" });
    }],
    ["the portal's store was chosen in Store settings, then QuickBooks turned on", async () => { await accountingOff(); await db.delete(setting).where(eq(setting.key, "store.where")); await choose("portal"); await turnOn(); }],
    ["the store was changed to another place and back", async () => { await choose("none"); await turnOff(); await choose("portal"); await turnOn(); }],
  ];
  it.each(BEFORE.flatMap(([what, before]) => KEPT_BEFORE.map(([kept, value]) => [what, kept, before, value] as const)))(
    "%s, with %s: no read moves it, and a confirmed press does", async (_what, _kept, before, value) => {
      const moved = () => moves().then((all) => all.filter((x) => (x.after as { why?: string }).why === "qbo_native"));
      await before();
      if (value) await keepBefore(value); // else whatever this build kept just now stays
      await reconnect();
      expect((await booksToMoveInto())!.key).toBe("quickbooks");
      const was = await everything();
      await runStoreJob(new Date(START));
      await runStoreJob(new Date(START + 25 * HOUR));
      asStaff(keeper);
      expect(await readItemsAction()).toEqual({ ok: true, message: "Read 2 items from QuickBooks that can be sold. The store hasn't moved." });
      expect(await everything()).toBe(was);
      expect(await moved()).toEqual([]);
      const html = await renderPage(StoreItemsPage, { searchParams: {} });
      expect(html).toContain("This store hasn&#x27;t moved to QuickBooks yet");
      expect(html).toContain(REVIEW);
      expect(html).not.toContain("items can&#x27;t be moved");
      expect(await renderPage(MoveStorePage)).toContain("Move this store and hide 1 item");
      await db.execute(sql`update setting set value = value - 'staffAt' where key = 'store.catalog.pace.quickbooks'`);
      expect(await pressMove((await movePlan(quickbooks))!.digest)).toEqual({ ok: true, message: "The store is in QuickBooks now. Check which items families see." });
      expect(await where()).toEqual({ where: "quickbooks" });
      expect(await moved()).toHaveLength(1);
    });

  /** The store has moved once, and is the portal's again with QuickBooks on. */
  const movedAndBack = async () => {
    expect(await move()).toMatchObject({ ok: true, moved: true });
    await turnOff();
    await choose("portal");
    await turnOn();
    await reconnect();
    expect(await where()).toEqual({ where: "portal" });
  };

  it("a store that moved and went back can move again with its new items", async () => {
    await movedAndBack();
    const pin = await seedStoreItem({ name: "Band pin", place: 4, options: [{ name: "One size", priceCents: 300 }] });
    stub.items.push(ITEM("73", "Pin sales"));
    await readItems({ reason: "staff", actor: actor(), ip: null });
    await link(pin.itemId, "73");
    await seedShipping({ on: true, flatCents: 800, heavyCents: 0, product: { id: "1", scope: MONEY_REALM } }); // turned off by the move, and said so
    asStaff(keeper);
    expect(await pressMove(await look())).toEqual({ ok: true, message: "The store is in QuickBooks now. Check which items families see. Shipping is off." });
    expect(await itemRow(pin.itemId)).toMatchObject({ source: "quickbooks", sourceId: "73", name: "Pin sales", shown: true });
    expect(await where()).toEqual({ where: "quickbooks" });
  });

  it("one of its new items tied to a product already in the store refuses the move, and nothing changes", async () => {
    await movedAndBack();
    const pin = await seedStoreItem({ name: "Band pin", place: 4, options: [{ name: "One size", priceCents: 300 }] });
    await link(pin.itemId, "71"); // the T-shirt's product since the first move
    const seen = await look(), was = await everything();
    asStaff(keeper);
    expect(await pressMove(seen)).toEqual({ ok: false, errors: ["Nothing moved. A product chosen here is already in the store from QuickBooks, so these items can't move, but an Admin can choose QuickBooks in Store settings instead."] });
    expect(await everything()).toBe(was);
    for (const html of [await renderPage(StoreItemsPage, { searchParams: {} }), await renderPage(MoveStorePage)]) {
      expect(html).toContain("A product chosen here is already in the store from QuickBooks, so these items can&#x27;t move, but an Admin can choose QuickBooks in Store settings instead.");
      expect(html).not.toContain("Review moving this store");
      expect(html).not.toContain("Move this store and hide");
    }
  });
});

describe("Store settings, for the portal's store with QuickBooks on", () => {
  type Offered = { value: string; warn?: string; warnLink?: { href: string; label: string } };
  /** The places offered, as the page gives them to its form, by their keys. */
  const offered = async () => {
    asStaff(await seedStaff({ email: "admin@club.example", name: "Dana Lee", admin: true })); // only an Admin may open it
    let given: Offered[] = [];
    whereForm.given = (o) => { given = o as Offered[]; };
    await renderPage(StoreSettingsPage);
    return Object.fromEntries(given.map((o) => [o.value, o]));
  };
  const NO_WAY_BACK = "you can't choose the portal's store again while QuickBooks Online is on.";

  it("sends staff to Store items to bring the items along, and says any other place leaves them", async () => {
    await look();
    const places = await offered(), link = { href: "/staff/store/items", label: "Open Store items" };
    expect(places.quickbooks).toMatchObject({ warn: "Your items won't move, families stop seeing them, and this can't be undone. To bring items along, use Store items instead.", warnLink: link });
    for (const other of ["square", "stripe", "none"]) expect(places[other], other).toMatchObject({ warn: `Your items won't move with the store, and ${NO_WAY_BACK}`, warnLink: link });
    expect(places.portal!.warn).toBeUndefined();
  });

  it("doesn't send them there when a product chosen here is already in the store", async () => {
    await seedStoreItem({ name: "Spirit wear sales", source: "quickbooks", sourceId: "71", shown: false, options: [{ name: "One size", priceCents: 1000, sourceId: "71" }] });
    await look();
    const places = await offered();
    expect(places.quickbooks!.warn).toBe(`Your current items leave the store, and none of them moves with it. You can't choose the portal's store again while QuickBooks Online is on.`);
    for (const other of ["square", "stripe", "none"]) expect(places[other]!.warn, other).toBe(`Your items won't move with the store, and ${NO_WAY_BACK}`);
    for (const place of Object.values(places)) expect(place.warnLink, place.value).toBeUndefined();
  });
});

describe("staff's confirmed press", () => {
  beforeEach(() => asStaff(keeper));
  const again = () => db.execute(sql`update setting set value = value - 'staffAt' where key = 'store.catalog.pace.quickbooks'`);

  it("moves it as they were shown, audited once as theirs, and two presses at once move it once", async () => {
    const seen = await look(), from = stub.apiCalls().length;
    const both = await Promise.all([pressMove(seen), pressMove(seen)]);
    expect(both.filter((x) => x.ok && !("status" in x))).toEqual([{ ok: true, message: "The store is in QuickBooks now. Check which items families see." }]);
    expect(both.filter((x) => x.ok && "status" in x && x.status === "waiting" || !x.ok)).toHaveLength(1);
    expect(stub.apiCalls().slice(from).filter((c) => /from Item\b/.test(c.query.get("query") ?? ""))).toHaveLength(1);
    expect(await moves()).toHaveLength(1);
    // Pressed again on a page drawn before, it says where the store is, never that nothing moved.
    expect(await pressMove(seen)).toEqual({ ok: true, message: "The store is in QuickBooks now. Check which items families see." });
    expect((await moves())[0]).toMatchObject({ actorId: keeper.id, permission: "Store.Items.ReadWrite", after: { why: "qbo_native", moved: 2 } });
  });

  const set = (id: () => string, v: Partial<typeof storeItem.$inferInsert>) => () => db.update(storeItem).set(v).where(eq(storeItem.id, id()));
  it.each<[string, () => Promise<unknown>]>([
    ["an item is renamed", set(() => lone.itemId, { name: "Fridge magnet" })],
    ["an item is hidden", set(() => lone.itemId, { shown: false })],
    ["a hidden item is left behind", () => seedStoreItem({ name: "Old scarf", shown: false, options: [{ name: "One size", priceCents: 700 }] })],
    ["an item loses the description that kept the books' from being read", set(() => tee.itemId, { description: "" })],
    ["an item is tied to another product", () => db.update(qboStoreItem).set({ itemQboId: "71" }).where(eq(qboStoreItem.itemId, cap.itemId))],
    ["an item's product is cleared", () => db.delete(qboStoreItem).where(eq(qboStoreItem.itemId, cap.itemId))],
    ["a product is put in another category in QuickBooks", async () => { stub.items[0]!.FullyQualifiedName = "Shirts:Spirit wear sales"; }],
    ["a product is renamed in QuickBooks", async () => { stub.items[0]!.Name = "Shirts"; }],
    ["a product's description is changed in QuickBooks, for an item with none", async () => { stub.items[1]!.Description = "New words"; }],
    ["a product loses its price in QuickBooks", async () => { stub.items[1]!.UnitPrice = 0; }],
    ["a product is made inactive in QuickBooks", async () => { stub.items[1]!.Active = false; }],
  ])("moves nothing when %s after they were shown it, and they look again", async (_what, change) => {
    const seen = await look();
    await change();
    const was = await everything();
    expect(await pressMove(seen)).toEqual({ ok: false, errors: ["Nothing moved, as the move's list has changed."] });
    expect(await everything()).toBe(was);
    expect(await moves()).toEqual([]);
    const now = (await movePlan(quickbooks))!.digest; // the new list, from the press's own read
    expect(now).not.toBe(seen);
    await again();
    expect((await pressMove(now)).ok).toBe(true);
    expect(await where()).toEqual({ where: "quickbooks" });
  });

  it("moves nothing when a reorder gives a shared product to another item after they were shown it", async () => {
    await link(lone.itemId, "72");
    const seen = await look();
    expect((await movePlan(quickbooks))!.rows.map((x) => [x.name, x.outcome])).toEqual([["Band T-shirt", "moves"], ["Club cap", "moves"], ["Car magnet", "shared"]]);
    await db.update(storeItem).set({ place: 0 }).where(eq(storeItem.id, lone.itemId));
    expect(await press(seen)).toMatchObject({ ok: true, refused: "changed" });
    expect((await movePlan(quickbooks))!.rows.map((x) => [x.name, x.outcome])).toEqual([["Car magnet", "moves"], ["Band T-shirt", "moves"], ["Club cap", "shared"]]);
    expect(await where()).toEqual({ where: "portal" });
  });

  it("is refused with a digest that is missing, malformed or forged, and to anyone without its permission", async () => {
    const seen = await look(), was = await everything();
    const from = stub.apiCalls().length;
    for (const bad of [undefined, null, "", "x", seen.toUpperCase() + "0", { seen }, [seen]]) {
      expect(await pressMove(bad)).toEqual({ ok: false, errors: [ACTION_FAILED] });
    }
    expect(stub.apiCalls().length).toBe(from); // none of those asks anything
    expect(await pressMove("f".repeat(64))).toMatchObject({ ok: false, errors: ["Nothing moved, as the move's list has changed."] });
    expect(await everything()).toBe(was);
    asStaff(await staffWith("orders@club.example", ["Store.Orders.ReadWrite"]));
    expect((await confirm(seen)).status).toBe(403);
    expect(await where()).toEqual({ where: "portal" });
  });

  // What the browser tests' presses stand on (tests/e2e/no-quickbooks-tokens.ts): their addresses are Intuit's own.
  it.each([["good", {}], ["run out", { accessExpiresAt: new Date(0) }]])(
    "with no token mode and a token that is %s, sends nothing to anyone with no limit in the way, though the page offers it", async (_what, token) => {
      const seen = await look();
      await db.update(qboConnection).set({ tokenMode: null, ...token });
      expect(await renderPage(StoreItemsPage, { searchParams: {} })).toContain(REVIEW);
      expect(await renderPage(MoveStorePage)).toContain("Move this store and hide 1 item");
      const sent = vi.spyOn(globalThis, "fetch");
      try {
        for (const pressed of [() => pressMove(seen), () => readItemsAction()]) {
          await again(); // no limit stops it
          expect((await pressed()).ok).toBe(false);
        }
        // Each did try, and was refused where the token is had: nothing left for QuickBooks, Intuit's sign-in or the relay.
        expect((await db.select().from(auditLog).where(eq(auditLog.action, "money.items.read.failed"))).map((x) => x.after)).toEqual([{ code: "not_connected" }, { code: "not_connected" }]);
        expect(sent).not.toHaveBeenCalled();
        // With its token mode again, the same press does ask, which this would have seen.
        await db.update(qboConnection).set({ tokenMode: "own_app", accessExpiresAt: new Date(Date.now() + HOUR) });
        await again();
        expect((await readItemsAction()).ok).toBe(true);
        expect(sent).toHaveBeenCalled();
      } finally { sent.mockRestore(); }
      expect(await where()).toEqual({ where: "portal" });
    });

  it("is limited as Read items is, saying nothing moved", async () => {
    const seen = await look();
    expect((await readItemsAction()).ok).toBe(true);
    const from = stub.apiCalls().length;
    expect(await pressMove(seen)).toMatchObject({ ok: true, status: "waiting", message: expect.stringMatching(/^Nothing moved, as QuickBooks was read less than a minute ago\. Wait \d+ seconds? before you try again\.$/) });
    expect(stub.apiCalls().length).toBe(from);
    expect(await where()).toEqual({ where: "portal" });
  });

  it("says why when its read doesn't work, or QuickBooks can't be moved into, and changes nothing", async () => {
    const seen = await look(), was = await everything();
    stub.failItems = true;
    expect(await pressMove(seen)).toEqual({ ok: false, errors: ["The items couldn't be read from QuickBooks or saved, so nothing moved. Try again in a little while."] });
    stub.failItems = false;
    await again();
    for (const i of stub.items) i.UnitPrice = 0;
    expect(await pressMove(seen)).toEqual({ ok: false, errors: ["Nothing moved. QuickBooks has no product or service with a price, so add one there, then read the items again."] });
    expect(await everything()).toBe(was);
  });

  it("is refused when an item of the store is one of QuickBooks' already", async () => {
    await seedStoreItem({ name: "Spirit wear sales", source: "quickbooks", sourceId: "71", shown: false, options: [{ name: "One size", priceCents: 1000, sourceId: "71" }] });
    const seen = await look(), was = await everything();
    expect((await movePlan(quickbooks))!.blocked).toBe("already_there");
    expect(await pressMove(seen)).toMatchObject({ ok: false, errors: ["Nothing moved. A product chosen here is already in the store from QuickBooks, so these items can't move, but an Admin can choose QuickBooks in Store settings instead."] });
    expect(await everything()).toBe(was);
  });

  it("says it moved when it did, though the answer was lost", async () => {
    const seen = await look();
    const catalog = quickbooks.slots["store.catalog"], real = catalog.read;
    const spy = vi.spyOn(catalog, "read").mockImplementationOnce(async () => { // it is kept, and then the answer fails
      spy.mockImplementation(real);
      expect(await press(seen)).toMatchObject({ ok: true, moved: true });
      throw new Error("lost");
    });
    try {
      expect(await pressMove(seen)).toEqual({ ok: true, message: "The store is in QuickBooks now. Check which items families see." });
    } finally { spy.mockRestore(); }
    expect(await moves()).toHaveLength(1);
  });

  it("says where the store is when a colleague's move comes first, even where a limit stops this press", async () => {
    const seen = await look();
    const scope = vi.spyOn(quickbooks.slots["store.catalog"].pace, "scope").mockImplementationOnce(async () => { // between this press's first look and its limit
      expect(await press(seen)).toMatchObject({ ok: true, moved: true });
      await db.insert(setting).values({ key: "store.catalog.pace.quickbooks", value: { scope: MONEY_REALM, triedAt: new Date().toISOString(), failures: 0, failed: false, okAt: null, staffAt: new Date().toISOString() } })
        .onConflictDoUpdate({ target: setting.key, set: { value: { scope: MONEY_REALM, triedAt: new Date().toISOString(), failures: 0, failed: false, okAt: null, staffAt: new Date().toISOString() } } });
      return MONEY_REALM;
    });
    const from = stub.apiCalls().length;
    try {
      expect(await pressMove(seen)).toEqual({ ok: true, message: "The store is in QuickBooks now. Check which items families see." });
      expect(scope).toHaveBeenCalled();
    } finally { scope.mockRestore(); }
    expect(stub.apiCalls().slice(from).filter((c) => /from Item\b/.test(c.query.get("query") ?? ""))).toHaveLength(1); // the colleague's alone
    expect(await moves()).toHaveLength(1);
  });

  it("is never undone by Use the portal's store pressed while it saves", async () => {
    let release!: () => void, began!: () => void;
    const gate = new Promise<void>((x) => { release = x; }), held = new Promise<void>((x) => { began = x; });
    const saving = db.transaction(async (tx) => { // the move's save, not yet kept
      await tx.execute(sql`update setting set value = '{"where":"quickbooks"}' where key = 'store.where'`);
      began();
      await gate;
    });
    await held;
    const chose = setStoreWhere("portal", op("Settings.Store.ReadWrite"));
    await vi.waitFor(async () => { // it has passed its first check and waits for the store's setting
      const [w] = await db.execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()`);
      expect(w!.n).toBeGreaterThan(0);
    }, { timeout: 10_000 });
    release();
    await saving;
    expect(await chose).toEqual({ ok: false, errors: ["With QuickBooks Online on, the club's store is in QuickBooks Online. Choose QuickBooks Online."] });
    expect(await where()).toEqual({ where: "quickbooks" });
  });

  it("takes QuickBooks' name for a moved item past the number the store lists", async () => {
    stub.items.push(...Array.from({ length: 520 }, (_, n) => ITEM(String(2000 + n), `Item ${n}`)), ITEM("99999", "Cap sales", { Description: "Adjustable." }));
    await db.update(qboStoreItem).set({ itemQboId: "99999" }).where(eq(qboStoreItem.itemId, cap.itemId));
    expect(await move()).toMatchObject({ ok: true, moved: true });
    expect(await itemRow(cap.itemId)).toMatchObject({ sourceId: "99999", name: "Cap sales", description: "Adjustable.", goneAt: null });
  });
});

describe("the page that moves the store", () => {
  beforeEach(() => asStaff(keeper));
  const PRESS = /Move this store (and hide \d+ items?|to QuickBooks)<\/button>/;

  it("is only for staff who may move it, and Not found with no books to move into, where the action moves nothing either", async () => {
    const seen = await look(), was = await everything();
    const html = await renderPage(MoveStorePage);
    expect(html).toMatch(PRESS);
    // As the server draws it, it can't be ticked, and the press can't be seen: its first list needs a tick too.
    expect(html).toMatch(/<input type="checkbox"[^>]*\sdisabled=""[^>]*\/>I&#x27;ve checked everything this move will change/);
    expect(html).not.toMatch(/<input type="checkbox"[^>]*\schecked=""/);
    expect(html).toContain('<div class="stack" style="visibility:hidden"><p class="hint">The move can&#x27;t be undone');
    asStaff(await staffWith("orders@club.example", ["Store.Orders.ReadWrite"]));
    expect(await pageOutcome(MoveStorePage)).toEqual({ redirect: "/refused" });
    expect((await confirm(seen)).status).toBe(403);
    asStaff(keeper);
    await accountingOff();
    expect(await pageOutcome(MoveStorePage)).toEqual({ notFound: true });
    expect(await renderPage(StoreItemsPage, { searchParams: {} })).not.toContain("/staff/store/items/move");
    const from = stub.apiCalls().length;
    expect((await pressMove(seen)).ok).toBe(false);
    expect(stub.apiCalls().length).toBe(from);
    expect(await everything()).toBe(was);
  });

  it("changes nothing and asks nothing when it is opened, in any state", async () => {
    await look();
    const rows = async () => JSON.stringify([await everything(), await db.select().from(setting).orderBy(asc(setting.key)), await db.select().from(auditLog).orderBy(asc(auditLog.id)), await db.select().from(qboItem).orderBy(asc(qboItem.qboId))]);
    const sent = vi.spyOn(globalThis, "fetch");
    try {
      for (const change of [async () => undefined, () => db.delete(qboStoreItem), () => db.update(storeItem).set({ shown: false }), () => db.delete(setting).where(eq(setting.key, "quickbooks.items.read"))]) {
        await change();
        const was = await rows();
        await renderPage(MoveStorePage);
        expect(await rows()).toBe(was);
      }
      expect(sent).not.toHaveBeenCalled();
    } finally { sent.mockRestore(); }
  });

  it.each<[string, () => Promise<unknown>, string]>([
    ["no list has been read yet", () => db.delete(setting).where(eq(setting.key, "quickbooks.items.read")), "Press Read items from QuickBooks on Store items to see what would move."],
    ["nothing families see would be left", () => db.delete(qboStoreItem), "Moving now would leave families with no items"],
    ["none of its items would move", async () => { await db.delete(qboStoreItem); await db.update(storeItem).set({ shown: false }); }, "None of your items would move"],
    ["QuickBooks can't be read", () => db.update(qboConnection).set({ lastError: "Intuit no longer accepts this connection. Connect QuickBooks again. (invalid_grant)" }), "First, an Admin needs to connect QuickBooks and read the roster"],
    ["it is another store", () => db.update(setting).set({ value: { where: "square" } }).where(eq(setting.key, "store.where")), "This store isn&#x27;t the portal&#x27;s own, so there is nothing to move to QuickBooks."],
    ["it has moved", async () => { expect(await move()).toMatchObject({ moved: true }); }, "This store is in QuickBooks already, so there is nothing to move."],
  ])("says so, with no press and no list, when %s", async (_what, change, words) => {
    await look();
    expect(await renderPage(MoveStorePage)).toMatch(PRESS);
    await change();
    const html = await renderPage(MoveStorePage);
    expect(html).toContain(words);
    expect(html).toMatch(/<p class="page-back"><a class="btn btn-text" href="\/staff\/store\/items"><svg.*?<\/svg>Back to Store items<\/a><\/p>/);
    expect(html).not.toMatch(PRESS);
    expect(html).not.toContain("will move</span>");
    expect(html).not.toContain("will be hidden");
    expect(html).not.toContain("once you press the button");
  });

  const MAY_BE_MOVING = "This store may be moving right now. Reload the page in a minute to check, though it can take a few minutes.";
  /** A read's claim, as pace.ts keeps it, that ends this many minutes from now. */
  const claim = async (minutes: number, mark: Record<string, unknown>) => {
    const value = { scope: `${MONEY_REALM} move`, triedAt: new Date().toISOString(), failures: 1, failed: false, okAt: null, staffAt: null, reading: { id: "x", until: new Date(Date.now() + minutes * MIN).toISOString(), ...mark } };
    await db.insert(setting).values({ key: "store.catalog.pace.quickbooks", value }).onConflictDoUpdate({ target: setting.key, set: { value } });
  };

  it("says the store may be moving, with no box, press or list, while a confirmed press runs and no longer", async () => {
    const seen = await look();
    let during = "";
    stub.beforeItemsAnswer = async () => { // while the press's read is made: the page as a reload draws it, then a colleague's change
      stub.beforeItemsAnswer = null;
      during = await renderPage(MoveStorePage);
      await db.update(storeItem).set({ name: "Fridge magnet" }).where(eq(storeItem.id, lone.itemId));
      return stub.items;
    };
    expect(await pressMove(seen)).toEqual({ ok: false, errors: ["Nothing moved, as the move's list has changed."] });
    expect(during).toContain(MAY_BE_MOVING);
    expect(during).not.toMatch(PRESS);
    for (const gone of ['type="checkbox"', "will move</span>", "once you press the button", "This happens at once"]) expect(during).not.toContain(gone);
    const after = await renderPage(MoveStorePage);
    expect(after).not.toContain(MAY_BE_MOVING);
    expect(after).toMatch(PRESS);
  });

  it("never says so for the worker's read or Read items", async () => {
    await look();
    const during: string[] = [];
    const watch = () => { stub.beforeItemsAnswer = async () => { stub.beforeItemsAnswer = null; during.push(await renderPage(MoveStorePage)); return stub.items; }; };
    watch();
    expect((await readCatalogWhenDue(quickbooks, new Date(), { review: true }))!.ok).toBe(true);
    watch();
    expect((await readItemsAction()).ok).toBe(true);
    expect(during).toHaveLength(2);
    for (const html of during) { expect(html).not.toContain(MAY_BE_MOVING); expect(html).toMatch(PRESS); }
  });

  it.each<[string, number, Record<string, unknown>, boolean]>([
    ["a press's claim under way", 4, { press: true }, true],
    ["a press's claim past its end", -1, { press: true }, false],
    ["a claim kept before it said whose it was", 4, {}, false],
    ["a claim whose mark can't be read", 4, { press: "yes" }, false],
  ])("goes by the claim alone: %s", async (_what, minutes, mark, says) => {
    await look();
    await claim(minutes, mark);
    const html = await renderPage(MoveStorePage);
    expect(html.includes(MAY_BE_MOVING)).toBe(says);
    expect(PRESS.test(html)).toBe(!says);
    expect((await paceState(quickbooks))!.reading).toMatchObject({ id: "x" }); // it still holds off other reads, whatever its mark
  });

  it("says where the store is, not that it may be moving, once it has moved and its claim hasn't ended yet", async () => {
    expect(await move()).toMatchObject({ moved: true });
    await claim(4, { press: true });
    const html = await renderPage(MoveStorePage);
    expect(html).toContain("This store is in QuickBooks already, so there is nothing to move.");
    expect(html).not.toContain(MAY_BE_MOVING);
  });

  it("is drawn again with every answer of its press, and says where the store is", async () => {
    const drawn = async (seen: string) => {
      const from = revalidatedPaths().length;
      const r = await pressMove(seen);
      expect(revalidatedPaths().slice(from)).toEqual(expect.arrayContaining(["/staff/store/items", "/staff/store/items/move"]));
      return r;
    };
    const again = () => db.execute(sql`update setting set value = value - 'staffAt' where key = 'store.catalog.pace.quickbooks'`);
    const seen = await look();
    stub.failItems = true;
    expect((await drawn(seen)).ok).toBe(false); // a read that fails
    expect(await renderPage(MoveStorePage)).toContain("The last read of QuickBooks didn&#x27;t work");
    expect(await drawn(seen)).toMatchObject({ ok: true, status: "waiting" }); // a limit
    stub.failItems = false;
    await again();
    await db.update(storeItem).set({ name: "Fridge magnet" }).where(eq(storeItem.id, lone.itemId));
    expect(await drawn(seen)).toEqual({ ok: false, errors: ["Nothing moved, as the move's list has changed."] }); // a changed list
    expect(await renderPage(MoveStorePage)).toContain("Fridge magnet");
    await again();
    const links = await db.select().from(qboStoreItem);
    await db.delete(qboStoreItem);
    expect(await drawn(seen)).toMatchObject({ ok: false, errors: [expect.stringContaining("Moving now would leave families with no items")] }); // a refusal
    expect(await renderPage(MoveStorePage)).not.toMatch(PRESS);
    await db.insert(qboStoreItem).values(links);
    await again();
    expect(await drawn((await movePlan(quickbooks))!.digest)).toEqual({ ok: true, message: "The store is in QuickBooks now. Check which items families see." });
    expect(await renderPage(MoveStorePage)).toContain("This store is in QuickBooks already, so there is nothing to move.");
    expect(await renderPage(StoreItemsPage, { searchParams: {} })).toContain("Items from QuickBooks");
    expect(await moves()).toHaveLength(1);
  });
});
