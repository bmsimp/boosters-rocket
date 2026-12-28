import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { env } from "@/env";
import { ACTION_FAILED } from "@/app/components/action-error";
import { AccessDenied, staffAction } from "@/lib/guards";
import { getSetupState } from "@/lib/setup/state";
import { booksToMoveInto } from "@/lib/store/books-move";
import { moveStoreNow } from "@/lib/store/pace";
import { shippingSetting } from "@/lib/store/shipping";
import { booksCatalog, storedWhere } from "@/lib/store/where";
import { blockWords, failedWords, MOVE_UNKNOWN, readingAlready, type MoveAnswer } from "../../move-words";

export const dynamic = "force-dynamic";

const ITEMS = "Store.Items.ReadWrite" as const;
/** The body is one digest: {"seen":"<64 characters>"}. */
const MAX_BYTES = 256;

const answer = (status: number, body: MoveAnswer) => NextResponse.json(body, { status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });
/** One answer for every refusal, whatever the reason. Nothing has been read or moved. */
const refused = (status: number) => answer(status, { ok: false, errors: [ACTION_FAILED] });

/** Only from the portal's own pages: a browser names where a POST comes from, and its word is never taken from a forwarded header. */
function fromThisPortal(h: Headers): boolean {
  const site = h.get("sec-fetch-site");
  return h.get("origin") === new URL(env.APP_URL).origin && (site === null || site === "same-origin");
}

/** The digest the body names, or null for anything else. The bytes are counted as they arrive, whatever the request says of its length. */
async function seenIn(req: Request): Promise<string | null> {
  if (!req.body) return null;
  const reader = req.body.getReader(), bytes = new Uint8Array(MAX_BYTES);
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (got + value.byteLength > MAX_BYTES) { await reader.cancel().catch(() => undefined); return null; }
    bytes.set(value, got);
    got += value.byteLength;
  }
  let body: unknown;
  try { body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, got))); } catch { return null; }
  if (typeof body !== "object" || body === null || Array.isArray(body) || Object.keys(body).length !== 1 || !("seen" in body)) return null;
  return typeof body.seen === "string" && /^[0-9a-f]{64}$/.test(body.seen) ? body.seen : null;
}

const refreshItems = () => { revalidatePath("/staff/store/items"); revalidatePath("/staff/store/items/move"); revalidatePath("/store", "layout"); };
/** `shippingOff`: this press turned shipping off, as any move of the store does. */
const storeIsIn = (books: string, shippingOff = false): MoveAnswer => ({ ok: true, message: `The store is in ${books} now. Check which items families see.${shippingOff ? " Shipping is off." : ""}` });
const MOVE_NOT_OFFERED: MoveAnswer = { ok: false, errors: ["This store can't be moved from here any more, so nothing moved. Reload the page to see where it is now."] };

/**
 * The press itself, behind the guard every staff action has (staffAction(): the session, Store.Items.ReadWrite, and an
 * `access.refused` row for a missing permission). `seen` is untrusted: the plan is worked out again from this press's own
 * read, under the locks, so it moves just what was shown or nothing (moveStoreNow()).
 */
const press = staffAction(ITEMS, async (ctx, req: Request): Promise<Response> => {
  const seen = await seenIn(req);
  if (seen === null) return refused(400);
  const into = await booksToMoveInto();
  if (!into) {
    refreshItems();
    const books = await booksCatalog(); // a colleague's press may have moved it
    return answer(200, books && (await storedWhere()) === books.key ? storeIsIn(books.nouns?.books ?? books.name) : MOVE_NOT_OFFERED);
  }
  const name = into.nouns?.books ?? into.name;
  const shipped = (await shippingSetting()).on;
  const r = await moveStoreNow(into, { door: "staff", id: ctx.staffUserId, label: ctx.email }, { seen, permission: ITEMS, ip: ctx.ip });
  refreshItems(); // every answer, a limit's too, brings the list as it is now
  // The save's answer can be lost after it was kept, or a colleague's press come first: only the store itself says it didn't move.
  if ((r.ok && r.moved) || (await storedWhere()) === into.key) {
    revalidatePath("/staff/settings/store");
    return answer(200, storeIsIn(name, shipped && !(await shippingSetting()).on));
  }
  if (!r.ok && r.why === "reading") return answer(200, { ok: true, status: "waiting", message: readingAlready(name) });
  if (!r.ok && r.why === "too_soon" && "seconds" in r) {
    return answer(200, { ok: true, status: "waiting", message: `Nothing moved, as ${name} was read less than a minute ago. Wait ${r.seconds} ${r.seconds === 1 ? "second" : "seconds"} before you try again.` });
  }
  if (!r.ok) return answer(200, { ok: false, errors: [`${failedWords(r.why, name).slice(0, -1)}, so nothing moved. Try again in a little while.`] });
  if (r.refused === "changed") return answer(200, { ok: false, errors: ["Nothing moved, as the move's list has changed."] });
  if (r.refused) return answer(200, { ok: false, errors: [`Nothing moved. ${blockWords(r.refused, name)}`] });
  return answer(200, MOVE_NOT_OFFERED);
});

/**
 * Move this store to the club's books (the store spec, section 9.5): staff's confirmed press, and the only thing that
 * moves the portal's store (the owner's decision of 2026-11-30). It is a route and not a server action because Next.js
 * keeps an action back while a link's page is still coming, and may send it later, after staff have taken back their
 * tick (2026-11-30). The browser may still send the request late: the press is when staff commit, and only the very
 * list they ticked can move. One that is sent twice moves it at most once: a later copy may make a read of its own, once
 * the limits have passed, but where the store is, is checked again under its lock.
 *
 * A route handler has no guard wrapper, so, in order and before anything is moved or the books are read: 404 with no
 * books to move into (the page is Not found then too); refused while setup is open (the proxy sends that to /setup
 * first); only from the portal's own origin (APP_URL's, and Sec-Fetch-Site where the browser says it), as JSON, with no
 * CORS headers, so no other site can make it, whatever a cookie's SameSite; then staffAction(), as an action has, each
 * time; then a body of at most 256 bytes that is one digest and nothing else. Every refusal says the same, nothing
 * redirects, and every answer is JSON that is never cached. An error is never said: it may have come after the move.
 */
export async function POST(req: Request): Promise<Response> {
  try {
    if (!(await booksCatalog())?.slots["store.catalog"]?.portalLinks) return refused(404);
    if ((await getSetupState()).status === "open") return refused(403);
    if (!fromThisPortal(req.headers)) return refused(403);
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers.get("content-type") ?? "")) return refused(415);
    return await press(req);
  } catch (e) {
    if (e instanceof AccessDenied) return refused(403);
    console.error("[store] a confirmed move's request failed", e instanceof Error ? e.name : "unknown");
    return answer(500, MOVE_UNKNOWN);
  }
}

const onlyPost = () => refused(405);
export const GET = onlyPost, HEAD = onlyPost, PUT = onlyPost, PATCH = onlyPost, DELETE = onlyPost, OPTIONS = onlyPost;
