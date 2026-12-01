import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { createHmac } from "node:crypto";

// QuickBooks is the stub here, never Intuit.
const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});
// What Next.js gives a route handler of the request it answers. Who is signed in is read for real, from its cookie.
const req = vi.hoisted(() => ({ headers: new Headers(), revalidated: [] as string[] }));
vi.mock("next/headers", () => ({ headers: async () => req.headers, cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: (path: string) => { req.revalidated.push(path); } }));

import { asc, eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { db } from "@/lib/db/client";
import { auditLog, qboItem, qboStoreItem, roleAssignment, setting, staffAuthSession, staffAuthUser, staffUser, storeItem } from "@/lib/db/schema";
import { movePlan } from "@/lib/store/books-move";
import { updateSetupState } from "@/lib/setup/state";
import { proxy, config as proxyConfig } from "@/proxy";
import { quickbooks } from "@/plugins/quickbooks/plugin";
import { readItems } from "@/plugins/quickbooks/money/items";
import { ACTION_FAILED } from "@/app/components/action-error";
import { MOVE_CONFIRM, MOVE_UNKNOWN } from "@/app/staff/(app)/store/items/move-words";
import * as route from "@/app/staff/(app)/store/items/move/confirm/route";
import { accountingOff, resetDb } from "../helpers/db";
import { connectCompany } from "../helpers/money";
import { MONEY_REALM } from "../helpers/parent";
import { startQboStub, type QboStub } from "../helpers/qbo-stub";
import { seedStoreItem, seedStoreWhere } from "../helpers/store";
import { staffWith } from "../helpers/roster-writes";

/**
 * The guards of the one route that moves the portal's store into the books (items/move/confirm/route.ts), each on its
 * own: a request that fails one is answered with the same words, never a redirect and never cached, and nothing is
 * moved, kept or asked of QuickBooks. The session is real: its cookie is signed, and its row is in the database.
 */
const ORIGIN = "http://localhost:3000", IP = "203.0.113.77";
let stub: QboStub, keeper: Awaited<ReturnType<typeof staffWith>>, seen: string, itemId: string;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());

/** Signs this staff member in: their session's row, and the cookie Better Auth gives for it. */
async function signIn(staff: { id: string; email: string }) {
  const token = `token-${staff.id}`, userId = `auth-${staff.id}`;
  await db.insert(staffAuthUser).values({ id: userId, name: staff.email, email: staff.email, emailVerified: true }).onConflictDoNothing();
  await db.insert(staffAuthSession).values({ id: `session-${staff.id}`, token, userId, expiresAt: new Date(Date.now() + 3_600_000) }).onConflictDoNothing();
  await db.update(staffUser).set({ authUserId: userId }).where(eq(staffUser.id, staff.id));
  const signature = createHmac("sha256", "test-secret-test-secret-test-secret-32").update(token).digest("base64");
  req.headers = new Headers({ cookie: `br_staff.session_token=${encodeURIComponent(`${token}.${signature}`)}`, "cf-connecting-ip": IP });
}

const PLAIN = { origin: ORIGIN, "sec-fetch-site": "same-origin", "content-type": "application/json" };
type Sent = { headers?: Record<string, string | null>; body?: BodyInit | null; signal?: AbortSignal };
/** The page's own request, with what a test changes of it (a header set to null is left out). */
function post(o: Sent = {}): Request {
  const headers = Object.entries({ ...PLAIN, ...o.headers }).filter((h): h is [string, string] => h[1] !== null);
  return new Request(`${ORIGIN}${MOVE_CONFIRM}`, { method: "POST", headers, body: o.body === undefined ? JSON.stringify({ seen }) : o.body, signal: o.signal, ...({ duplex: "half" } as object) });
}
const send = (o?: Sent) => route.POST(post(o));
/** Everything a press could move, keep or read, and what was asked of QuickBooks. */
const everything = async () => JSON.stringify([await db.select().from(storeItem).orderBy(asc(storeItem.id)), await db.select().from(qboItem).orderBy(asc(qboItem.qboId)),
  await db.select().from(setting).orderBy(asc(setting.key)), stub.calls.length]);
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action));
async function expectRefused(res: Response, status: number) {
  expect(res.status).toBe(status);
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  expect(res.headers.get("location")).toBeNull();
  expect([...res.headers.keys()].filter((h) => h.startsWith("access-control"))).toEqual([]);
  expect(await res.json()).toEqual({ ok: false, errors: [ACTION_FAILED] });
}
/** Refused, with nothing moved, kept or read, and no request made. Its body is read only for a 400, past every other guard. */
async function nothingBut(status: number, o: Sent = {}) {
  const was = await everything(), fetched = vi.spyOn(globalThis, "fetch");
  try {
    const sent = post(o);
    await expectRefused(await route.POST(sent), status);
    if (status !== 400) expect(sent.bodyUsed).toBe(false);
    expect(fetched).not.toHaveBeenCalled();
  } finally { fetched.mockRestore(); }
  expect(await everything()).toBe(was);
  expect(await audits("store.where.changed")).toEqual([]);
  expect(req.revalidated).toEqual([]);
}

beforeEach(async () => {
  await resetDb();
  await updateSetupState({ status: "finished" });
  stub.reset();
  req.revalidated.length = 0;
  await connectCompany(stub);
  await seedStoreWhere("portal");
  keeper = await staffWith("keeper@club.example", ["Store.Items.ReadWrite"]);
  stub.items = [{ Id: "71", Name: "Spirit wear sales", FullyQualifiedName: "Spirit wear sales", Type: "NonInventory", Active: true, UnitPrice: 10, Taxable: true, SyncToken: "0" }];
  itemId = (await seedStoreItem({ name: "Band T-shirt", place: 1, options: [{ name: "Adult L", priceCents: 2000 }] })).itemId;
  await db.insert(qboItem).values({ qboId: "71", name: "Spirit wear sales", type: "NonInventory", active: true, realmId: MONEY_REALM, readAt: new Date() });
  await db.insert(qboStoreItem).values({ itemId, itemQboId: "71", realmId: MONEY_REALM });
  await readItems({ reason: "staff", actor: { door: "staff", id: keeper.id, label: keeper.email }, ip: null });
  seen = (await movePlan(quickbooks))!.digest;
  await signIn(keeper);
});

describe("who may press it", () => {
  it("refuses someone signed out, and a cookie that isn't signed", async () => {
    req.headers = new Headers({ "cf-connecting-ip": IP });
    await nothingBut(403);
    req.headers = new Headers({ cookie: `br_staff.session_token=${encodeURIComponent(`token-${keeper.id}.bm90IHNpZ25lZA==`)}` });
    await nothingBut(403);
    expect(await audits("access.refused")).toEqual([]);
  });

  it("refuses staff without the permission, kept as any staff action keeps it", async () => {
    const other = await staffWith("orders@club.example", ["Store.Orders.ReadWrite"]);
    await signIn(other);
    await nothingBut(403);
    expect((await audits("access.refused")).map((r) => [r.actorId, r.permission, r.ip])).toEqual([[other.id, "Store.Items.ReadWrite", IP]]);
  });

  it("refuses staff whose permission was taken away since they opened the page", async () => {
    await db.delete(roleAssignment).where(eq(roleAssignment.staffUserId, keeper.id));
    await nothingBut(403);
  });

  it("refuses staff who were disabled, and a session that ended, since they opened the page", async () => {
    await db.update(staffUser).set({ status: "disabled" }).where(eq(staffUser.id, keeper.id));
    await nothingBut(403);
    await db.update(staffUser).set({ status: "active" }).where(eq(staffUser.id, keeper.id));
    await db.delete(staffAuthSession);
    await nothingBut(403);
  });
});

describe("where it may come from", () => {
  it.each<[string, string | null]>([["none", null], ["null", "null"], ["another site", "https://evil.example"], ["a subdomain", "http://shop.localhost:3000"], ["another port", "http://localhost:3001"],
    ["https for http", "https://localhost:3000"], ["a path", "http://localhost:3000/"], ["a longer host", "http://localhost:3000.evil.example"], ["two", "http://localhost:3000, http://localhost:3000"]])(
    "refuses an Origin that is %s", async (_what, origin) => { await nothingBut(403, { headers: { origin } }); });

  it.each(["cross-site", "same-site", "none", ""])("refuses Sec-Fetch-Site %j", async (site) => { await nothingBut(403, { headers: { "sec-fetch-site": site } }); });

  it("never takes a forwarded host for the portal's own", async () => {
    await nothingBut(403, { headers: { origin: "https://evil.example", host: "evil.example", "x-forwarded-host": "evil.example", "x-forwarded-proto": "https" } });
  });

  it("takes a browser that doesn't say Sec-Fetch-Site, by its Origin", async () => {
    expect((await send({ headers: { "sec-fetch-site": null } })).status).toBe(200);
  });
});

describe("what it may be", () => {
  it.each<[string, string | null]>([["none", null], ["text", "text/plain"], ["text saying JSON", "text/plain; application/json"], ["a form", "application/x-www-form-urlencoded"], ["parts", "multipart/form-data; boundary=x"],
    ["another JSON", "application/json-patch+json"], ["another charset", "application/json; charset=utf-16"]])("refuses a content type that is %s", async (_what, type) => {
    await nothingBut(415, { headers: { "content-type": type }, body: new TextEncoder().encode(JSON.stringify({ seen })) });
  });

  it.each<[string, () => BodyInit | null]>([
    ["empty", () => ""], ["none at all", () => null], ["not JSON", () => "{seen}"], ["JSON and more", () => `${JSON.stringify({ seen })}x`], ["null", () => "null"], ["a list", () => JSON.stringify([seen])], ["the digest alone", () => JSON.stringify(seen)],
    ["without the digest", () => "{}"], ["something more", () => JSON.stringify({ seen, more: 1 })], ["another name", () => JSON.stringify({ digest: seen })],
    ["a number", () => JSON.stringify({ seen: 1 })], ["a list for the digest", () => JSON.stringify({ seen: [seen] })], ["null for the digest", () => JSON.stringify({ seen: null })],
    ["a short digest", () => JSON.stringify({ seen: seen.slice(1) })], ["a long digest", () => JSON.stringify({ seen: `${seen}0` })], ["capitals", () => JSON.stringify({ seen: "A".repeat(64) })], ["a line's end", () => JSON.stringify({ seen: `${seen}\n` })],
    ["bytes that aren't UTF-8", () => new Uint8Array([...new TextEncoder().encode(`{"seen":"${seen}`), 0xff, 0x22, 0x7d])],
  ])("refuses a body that is %s", async (_what, body) => { await nothingBut(400, { body: body() }); });

  it("refuses a body past 256 bytes, whatever its length says, and stops reading it there", async () => {
    const good = JSON.stringify({ seen });
    await nothingBut(400, { body: good + " ".repeat(257 - good.length) });
    await nothingBut(400, { headers: { "content-length": "76" }, body: good + " ".repeat(400) });
    let given = 0, stopped = false;
    const chunks = new ReadableStream<Uint8Array>({
      pull(c) { given += 1; if (given > 1000) c.close(); else c.enqueue(new Uint8Array(64).fill(0x20)); },
      cancel() { stopped = true; },
    });
    await nothingBut(400, { body: chunks });
    expect(stopped).toBe(true);
    expect(given).toBeLessThan(10);
  });

  it("takes exactly 256 bytes, in pieces", async () => {
    const text = JSON.stringify({ seen }), bytes = new TextEncoder().encode(text + " ".repeat(256 - text.length));
    const pieces = [bytes.slice(0, 10), bytes.slice(10, 11), bytes.slice(11)];
    const res = await send({ body: new ReadableStream({ pull(c) { const p = pieces.shift(); if (p) c.enqueue(p); else c.close(); } }) });
    expect(await res.json()).toMatchObject({ ok: true, message: "The store is in QuickBooks now. Check which items families see." });
  });

  it("answers only POST, and nothing but POST moves anything", async () => {
    const was = await everything();
    for (const method of ["GET", "HEAD", "PUT", "PATCH", "DELETE", "OPTIONS"] as const) {
      const handler = route[method] as unknown as (r: Request) => Response;
      expect(handler, method).toBeTypeOf("function");
      await expectRefused(handler(post()), 405);
    }
    expect(Object.keys(route).filter((k) => /^[A-Z]+$/.test(k)).sort()).toEqual(["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"]);
    expect(await everything()).toBe(was);
  });
});

describe("when it is there", () => {
  it("is Not found with QuickBooks off, before anything of who asks is read", async () => {
    await accountingOff();
    await nothingBut(404);
    const other = await staffWith("orders@club.example", ["Store.Orders.ReadWrite"]);
    await signIn(other);
    await nothingBut(404);
    expect(await audits("access.refused")).toEqual([]);
  });

  it("is refused while setup is open, and the proxy lets nothing to it then", async () => {
    await updateSetupState({ status: "open" });
    await nothingBut(403);
    for (const path of [MOVE_CONFIRM, `${MOVE_CONFIRM}/`, `${MOVE_CONFIRM}?x=1`]) {
      const res = await proxy(new NextRequest(`${ORIGIN}${path}`, { method: "POST" }));
      expect(res.headers.get("location"), path).toBe(`${ORIGIN}/setup`); // the page's fetch refuses a redirect
      expect(new RegExp(`^${proxyConfig.matcher[0]}$`).test(new URL(path, ORIGIN).pathname), path).toBe(true);
    }
  });
});

describe("the press itself", () => {
  const moved = { ok: true, message: "The store is in QuickBooks now. Check which items families see." };

  it("moves the store once, kept as that staff member's, and has both pages drawn again", async () => {
    const res = await send();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual(moved);
    expect((await audits("store.where.changed")).map((r) => [r.actorId, r.actorLabel, r.permission, r.ip, r.after])).toEqual([
      [keeper.id, keeper.email, "Store.Items.ReadWrite", IP, expect.objectContaining({ where: "quickbooks", why: "qbo_native", moved: 1 })]]);
    expect(req.revalidated).toEqual(expect.arrayContaining(["/staff/store/items", "/staff/store/items/move", "/store", "/staff/settings/store"]));
  });

  it("moves it once when one press is sent twice, at once or one after the other, and says nothing false", async () => {
    let second: unknown;
    stub.beforeItemsAnswer = async () => { stub.beforeItemsAnswer = null; second = await (await send()).json(); return stub.items; }; // while the first is at QuickBooks
    expect(await (await send()).json()).toEqual(moved);
    expect(second).toMatchObject({ ok: true, status: "waiting", message: "QuickBooks is being read already, so we can't tell yet whether the store will move. Reload the page in a minute to check, though it can take a few minutes." });
    expect(await (await send()).json()).toEqual(moved); // a late copy: where the store is, not a second move
    expect(await audits("store.where.changed")).toHaveLength(1);
  });

  it("moves it once when the first of two copies fails and the limit has passed before the second, and a third moves nothing", async () => {
    stub.failItems = true;
    expect(await (await send()).json()).toMatchObject({ ok: false });
    expect(await audits("store.where.changed")).toEqual([]);
    stub.failItems = false;
    await db.execute(sql`update setting set value = value - 'staffAt' where key = 'store.catalog.pace.quickbooks'`); // a minute later
    const from = stub.apiCalls().length;
    expect(await (await send()).json()).toEqual(moved); // a read of its own
    expect(stub.apiCalls().length).toBeGreaterThan(from);
    await db.execute(sql`update setting set value = value - 'staffAt' where key = 'store.catalog.pace.quickbooks'`);
    expect(await (await send()).json()).toEqual(moved);
    expect(await audits("store.where.changed")).toHaveLength(1);
  });

  it("moves nothing for any list but the one now, and does for one that changed and changed back", async () => {
    const was = seen, read = async () => readItems({ reason: "staff", actor: { door: "staff", id: keeper.id, label: keeper.email }, ip: null });
    const again = () => db.delete(setting).where(eq(setting.key, "store.catalog.pace.quickbooks"));
    await db.update(storeItem).set({ name: "Renamed" }).where(eq(storeItem.id, itemId));
    expect(await (await send()).json()).toEqual({ ok: false, errors: ["Nothing moved, as the move's list has changed."] });
    expect(await audits("store.where.changed")).toEqual([]);
    await again();
    await db.update(storeItem).set({ name: "Band T-shirt" }).where(eq(storeItem.id, itemId));
    await read();
    expect((await movePlan(quickbooks))!.digest).toBe(was); // it is the same list
    expect(await (await send()).json()).toEqual(moved);
  });

  it("is limited as Read items is, with nothing asked", async () => {
    stub.failItems = true;
    expect(await (await send()).json()).toMatchObject({ ok: false, errors: [expect.stringContaining("so nothing moved")] });
    stub.failItems = false;
    const from = stub.calls.length;
    expect(await (await send()).json()).toMatchObject({ ok: true, status: "waiting", message: expect.stringMatching(/^Nothing moved, as QuickBooks was read less than a minute ago\. Wait \d+ seconds? before/) });
    expect(stub.calls.length).toBe(from);
    expect(await audits("store.where.changed")).toEqual([]);
  });

  it("goes on when its browser has gone: one move, kept once", async () => {
    const gone = new AbortController();
    let reached!: () => void, letGo!: () => void;
    const atQuickBooks = new Promise<void>((r) => { reached = r; }), go = new Promise<void>((r) => { letGo = r; });
    stub.beforeItemsAnswer = async () => { stub.beforeItemsAnswer = null; reached(); await go; return stub.items; };
    const answered = route.POST(post({ signal: gone.signal }));
    await atQuickBooks;
    gone.abort();
    expect(await audits("store.where.changed")).toEqual([]); // held there, so nothing has moved yet
    letGo();
    expect(await (await answered).json()).toEqual(moved);
    expect((await audits("store.where.changed")).map((r) => [r.actorId, r.permission, r.ip])).toEqual([[keeper.id, "Store.Items.ReadWrite", IP]]);
  });

  it("says only that it can't tell after an error, with no details", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const boom = vi.spyOn(quickbooks.slots["store.catalog"].pace, "scope").mockRejectedValue(new Error("secret detail"));
    try {
      const res = await send();
      expect(res.status).toBe(500);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const text = await res.text();
      expect(JSON.parse(text)).toEqual(MOVE_UNKNOWN);
      expect(text).not.toContain("secret");
      expect(JSON.stringify(logged.mock.calls)).not.toContain("secret");
    } finally { boom.mockRestore(); logged.mockRestore(); }
  });
});
