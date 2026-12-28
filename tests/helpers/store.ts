import { db } from "@/lib/db/client";
import { setting, staffUser, storeBuyer, storeBagCode, storeBagLine, storeCode, storeCodeItem, storeItem, storeOption, storeOrder, storeOrderAddress, storeOrderLine } from "@/lib/db/schema";
import { seedStaff } from "./db";
import type { AppFamilyId, AppStudentId } from "@/lib/families/ids";
import { STORE_WHERE_KEY } from "@/lib/store/rules";
import { STORE_SHIPPING_KEY, type ItemShips, type ShipAddress, type ShippingSetting } from "@/lib/store/shipping-rules";
import type { Plugin, StoreCatalogItem, StoreCheckoutAnswer, StoreCheckoutOrder, StoreOrderStanding } from "@/plugins/types";

/** Says where the club's store is: "none", "portal" or a store plugin's key (which the test turns on itself). */
export async function seedStoreWhere(where: string): Promise<void> {
  await db.insert(setting).values({ key: STORE_WHERE_KEY, value: { where } }).onConflictDoUpdate({ target: setting.key, set: { value: { where } } });
}

/** The club's shipping choice, as Store settings saves it. */
export async function seedShipping(value: ShippingSetting): Promise<void> {
  await db.insert(setting).values({ key: STORE_SHIPPING_KEY, value }).onConflictDoUpdate({ target: setting.key, set: { value } });
}

/** An item of the store with its sizes: shown unless said, of the portal's own store unless a source is given. */
export async function seedStoreItem(o: {
  name: string; description?: string; shown?: boolean; place?: number; source?: string; sourceId?: string; ownSizes?: boolean; ships?: ItemShips;
  options: { name: string; priceCents: number; stock?: number | null; held?: number; sourceId?: string | null; stockAtSource?: boolean }[];
}): Promise<{ itemId: string; optionIds: string[] }> {
  const source = o.source ?? "portal";
  const [item] = await db.insert(storeItem).values({ source, sourceId: source === "portal" ? null : (o.sourceId ?? `${o.name}-id`), name: o.name, description: o.description ?? "",
    shown: o.shown ?? true, place: o.place ?? 0, ownSizes: o.ownSizes ?? false, ships: o.ships ?? "no" }).returning({ id: storeItem.id });
  const optionIds: string[] = [];
  let at = 0;
  for (const op of o.options) {
    const [row] = await db.insert(storeOption).values({ itemId: item!.id, sourceId: source === "portal" ? null : op.sourceId !== undefined ? op.sourceId : `${o.name}-${op.name}`, name: op.name,
      priceCents: op.priceCents, stock: op.stock ?? null, stockAtSource: op.stockAtSource ?? false, held: op.held ?? 0, place: ++at }).returning({ id: storeOption.id });
    optionIds.push(row!.id);
  }
  return { itemId: item!.id, optionIds };
}

/** A line of a family's bag. */
export async function seedBagLine(o: { familyId: AppFamilyId; optionId: string; quantity: number; forStudentId?: AppStudentId | null; addedBy: string }): Promise<string> {
  const [row] = await db.insert(storeBagLine).values({ familyId: o.familyId, optionId: o.optionId, quantity: o.quantity, forStudentId: o.forStudentId ?? null, addedBy: o.addedBy })
    .returning({ id: storeBagLine.id });
  return row!.id;
}

/** A discount code of the store: $5.00 off the whole bag, with no end and no limit, unless said. */
export async function seedStoreCode(o: { words: string; amountCents?: number; percent?: number; itemIds?: string[]; endsOn?: string | null; usesMax?: number | null; onceEach?: boolean; ended?: boolean }): Promise<string> {
  const percent = o.percent ?? null;
  const [staff] = await db.select({ id: staffUser.id }).from(staffUser).limit(1);
  const madeBy = staff?.id ?? (await seedStaff({ email: "codes@club.example", name: "Codes" })).id;
  const [row] = await db.insert(storeCode).values({ words: o.words, capitals: o.words.toUpperCase(), kind: percent === null ? "amount" : "percent", amountCents: percent === null ? (o.amountCents ?? 500) : null, percent,
    chosenItems: o.itemIds !== undefined, endsOn: o.endsOn ?? null, usesMax: o.usesMax ?? null, onceEach: o.onceEach ?? false, madeBy, endedAt: o.ended ? new Date() : null }).returning({ id: storeCode.id });
  if (o.itemIds?.length) await db.insert(storeCodeItem).values(o.itemIds.map((itemId) => ({ codeId: row!.id, itemId })));
  return row!.id;
}

/** Keeps a code with a family's bag. */
export async function seedBagCode(o: { familyId: AppFamilyId; codeId: string; addedBy: string }): Promise<void> {
  await db.insert(storeBagCode).values(o);
}

/** An order of a family, with its lines, in the state given (paid unless said). */
export async function seedStoreOrder(o: {
  familyId: AppFamilyId; placedBy: string; state?: "waiting" | "table" | "paid" | "expired"; source?: string; payPlugin?: string | null; providerRef?: string | null; takenCents?: number | null; taxCents?: number | null; staffNote?: string | null;
  code?: { id: string; words: string; cents: number };
  /** An order to ship: what it cost, added to the total, and where it goes. */
  ship?: { cents: number; address: ShipAddress };
  lines: { optionId: string; itemName: string; optionName: string; quantity: number; priceCents: number; forName: string; forStudentId?: AppStudentId | null }[];
}): Promise<string> {
  const state = o.state ?? "paid";
  const total = o.lines.reduce((n, l) => n + l.quantity * l.priceCents, 0) - (o.code?.cents ?? 0) + (o.ship?.cents ?? 0);
  const [order] = await db.insert(storeOrder).values({ familyId: o.familyId, placedBy: o.placedBy, source: o.source ?? "portal", state, totalCents: total, shipCents: o.ship?.cents ?? null,
    payPlugin: o.payPlugin ?? null, providerRef: o.providerRef ?? null, takenCents: o.takenCents ?? null, taxCents: o.taxCents ?? null, staffNote: o.staffNote ?? null, paidAt: state === "paid" ? new Date() : null, closedAt: state === "expired" ? new Date() : null,
    codeId: o.code?.id ?? null, codeWords: o.code?.words ?? null, discountCents: o.code?.cents ?? null })
    .returning({ id: storeOrder.id });
  await db.insert(storeOrderLine).values(o.lines.map((l) => ({ orderId: order!.id, optionId: l.optionId, itemName: l.itemName, optionName: l.optionName,
    forStudentId: l.forStudentId ?? null, forName: l.forName, quantity: l.quantity, priceCents: l.priceCents })));
  if (o.ship) await db.insert(storeOrderAddress).values({ orderId: order!.id, ...o.ship.address, line2: o.ship.address.line2 || null });
  return order!.id;
}

/** This family's part of the store seedTwoFamilies() seeds: its order and bag, and the totals only its pages show. */
export type FamilyStore = { itemId: string; orderId: string; markers: string[]; staffOnly: string[] };

/**
 * The club store for family A and family B (tests/helpers/parent.ts): the portal's own store, open, with two items the
 * same for both (a scarf at $10.11 and a cap at $12.07). Each family has a paid order and a bag of its own, whose totals
 * are its markers: A ordered 3 scarves ($30.33 on its line; $36.50 taken on Square, its code's $1.13 off, $5.00 shipping and
 * $2.30 sales tax added) and has 2 caps in its bag ($24.14); B ordered 4 caps ($48.28; $55.83 taken, $1.17 off, $5.00
 * shipping and $3.72 tax) and has 5 scarves in its bag ($50.55), each on its line. No checkout makes an order with both a code
 * and shipping yet: it is here for what its pages show. Each order is shipped to an address of the family's own
 * (markers too). Each family also has a discount code of its own on its order and in its
 * bag (a word each, a marker; no code is taken while QuickBooks hasn't said it allows discounts, so a bag shows its code with the books off alone). Each order carries a note for staff (`staffOnly`), which no parent page may show, not even
 * to its own family (tests/integration/parent-isolation.test.ts). Each family's item param is the item it ordered: the catalog is shared, so its page is
 * the same for both, and shows neither family's order. A stranger bought seven caps in the public shop too: what they typed,
 * their order's id and its total are for staff (`staffOnly` of both), and no parent page of either family shows them.
 */
export async function seedTwoFamilyStore(a: { familyId: AppFamilyId; parentId: string }, b: { familyId: AppFamilyId; parentId: string }): Promise<{ a: FamilyStore; b: FamilyStore }> {
  await seedStoreWhere("portal");
  const scarf = await seedStoreItem({ name: "Club scarf", description: "Warm and blue.", place: 1, options: [{ name: "One size", priceCents: 1011 }] });
  const cap = await seedStoreItem({ name: "Club cap", place: 2, options: [{ name: "Adjustable", priceCents: 1207, stock: 50 }] });
  const scarfLine = (n: number) => ({ optionId: scarf.optionIds[0]!, itemName: "Club scarf", optionName: "One size", quantity: n, priceCents: 1011, forName: "The family" });
  const capLine = (n: number) => ({ optionId: cap.optionIds[0]!, itemName: "Club cap", optionName: "Adjustable", quantity: n, priceCents: 1207, forName: "The family" });
  const aNote = "Store note for staff: paid A in quarters";
  const bNote = "Store note for staff: paid B by grandparent";
  const aCode = { id: await seedStoreCode({ words: "CODEOFA1", amountCents: 113 }), words: "CODEOFA1", cents: 113 };
  const bCode = { id: await seedStoreCode({ words: "CODEOFB2", amountCents: 117 }), words: "CODEOFB2", cents: 117 };
  const aTo: ShipAddress = { name: "Parcel for A", line1: "11 Alder Shipping Way", line2: "Unit A7", city: "Aldertown", state: "IL", zip: "62711-0011" };
  const bTo: ShipAddress = { name: "Parcel for B", line1: "22 Birch Shipping Way", line2: "Unit B8", city: "Birchville", state: "WI", zip: "53722-0022" };
  const aOrder = await seedStoreOrder({ familyId: a.familyId, placedBy: a.parentId, payPlugin: "square", providerRef: "SQTWOFAMA", takenCents: 3650, taxCents: 230, lines: [scarfLine(3)], staffNote: aNote, code: aCode, ship: { cents: 500, address: aTo } });
  const bOrder = await seedStoreOrder({ familyId: b.familyId, placedBy: b.parentId, payPlugin: "square", providerRef: "SQTWOFAMB", takenCents: 5583, taxCents: 372, lines: [capLine(4)], staffNote: bNote, code: bCode, ship: { cents: 500, address: bTo } });
  await seedBagCode({ familyId: a.familyId, codeId: aCode.id, addedBy: a.parentId });
  await seedBagCode({ familyId: b.familyId, codeId: bCode.id, addedBy: b.parentId });
  await seedBagLine({ familyId: a.familyId, optionId: cap.optionIds[0]!, quantity: 2, addedBy: a.parentId });
  await seedBagLine({ familyId: b.familyId, optionId: scarf.optionIds[0]!, quantity: 5, addedBy: b.parentId });
  const [bought] = await db.insert(storeOrder).values({ familyId: null, placedBy: null, source: "stripe", state: "paid", totalCents: 8449, takenCents: 8449, payPlugin: "stripe", providerRef: "cs_twofamilies", paidAt: new Date() }).returning({ id: storeOrder.id });
  await db.insert(storeOrderLine).values({ ...capLine(7), forName: "", orderId: bought!.id });
  await db.insert(storeBuyer).values({ orderId: bought!.id, name: "Wilhelmina Strangeways", email: "wilhelmina@strangeways.example", pickupName: "Ferdinand Strangeways", pressId: crypto.randomUUID() });
  const stranger = [bought!.id, "$84.49", "Strangeways", "strangeways.example"];
  return {
    a: { itemId: scarf.itemId, orderId: aOrder, markers: ["$30.33", "$36.50", "$24.14", aOrder, aCode.words, ...Object.values(aTo).filter((v) => v.length > 2)], staffOnly: [aNote, ...stranger] },
    b: { itemId: cap.itemId, orderId: bOrder, markers: ["$48.28", "$55.83", "$50.55", bOrder, bCode.words, ...Object.values(bTo).filter((v) => v.length > 2)], staffOnly: [bNote, ...stranger] },
  };
}

/**
 * A store plugin for tests, of kind "store", filling every store slot with what the test sets: its catalog, the
 * payment page it answers, where its orders stand, and the ids a webhook names. Nothing under src/ knows it: a test
 * hands it to the core by replacing storeProvider() and installedPlugin() from outside (vi.mock).
 */
export type TestStore = {
  plugin: Plugin;
  /** Whether it can charge for shipping. */
  ships: boolean;
  /** Whether its page may add sales tax. */
  taxes: boolean;
  catalog: StoreCatalogItem[];
  answer: StoreCheckoutAnswer | null;
  begun: StoreCheckoutOrder[];
  states: Map<string, StoreOrderStanding>;
  cancels: Map<string, boolean>;
  webhook: { secret: string; refs: string[] };
};

export function makeTestStore(): TestStore {
  const t: TestStore = {
    ships: false, taxes: false, catalog: [], answer: null, begun: [], states: new Map(), cancels: new Map(), webhook: { secret: "test-store-secret", refs: [] },
    plugin: undefined as unknown as Plugin,
  };
  t.plugin = {
    key: "teststore", kind: "store", name: "Test Store", permissions: [], auditActions: {}, tables: [], settings: "store", pages: [], jobs: [],
    runJobs: async () => [], health: async () => [],
    slots: {
      "store.catalog": { read: async () => t.catalog, manageUrl: "https://store.example/items" },
      "store.checkout": { get ships() { return t.ships ? true as const : undefined; }, mayAddTax: async () => t.taxes, begin: async (order) => { t.begun.push(order); return t.answer ?? { ok: true, url: `https://store.example/pay/${order.reference}`, providerRef: `ref-${order.reference}` }; } },
      "store.orders": {
        states: async (refs) => new Map(refs.flatMap((r) => (t.states.has(r) ? [[r, t.states.get(r)!] as const] : []))),
        cancel: async (ref) => t.cancels.get(ref) ?? false,
      },
      "store.webhook": { verify: async (_body, headers) => (headers.get("x-test-signature") === t.webhook.secret ? t.webhook.refs : null) },
      "store.connect": { status: async () => ({ connected: true, account: "Test club account" }), step: async () => null },
    },
  };
  return t;
}
