// The portal's copy of a store plugin's item photos (docs/superpowers/specs/2026-11-29-store-plugin-design.md, sections
// 4 and 5; issue #334): each item's first photo, fetched from the source's own hosts and served by the portal, so no page
// names an address at the source. The catalog's save (./sync.ts) says which address each item has now (noteAddresses());
// the store job then fetches, outside any transaction, those it doesn't hold a copy of (copyPhotos()).
//
// `store_item.photo_url` is the address the kept photo came from, so an unchanged photo is never fetched again. The
// addresses still to fetch, with how their last tries went, are in the setting `store.photos.<source>`; a fetched photo is
// saved only while its item's address there is still the one fetched. A photo that can't be fetched or kept leaves its
// item as it was, and never fails the catalog's read. Worker and staff code only.
import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { setting, storeItem, storePhoto } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import type { Plugin } from "@/plugins/types";
import { checkPhoto } from "./photos";
import { STORE_PHOTO_MAX_BYTES } from "./rules";

/** At most this many photos are fetched in one run of the job. */
export const PHOTOS_A_RUN = 40;
/** No further photo is begun once a run has spent this long on them: the jobs after the store's wait for it. */
const RUN_MAX_MS = 30_000;
/** How long one photo may take, its bytes included. */
export const PHOTO_TIMEOUT_MS = 10_000;
/** An address that failed is tried again after an hour, each wait twice the last, up to a day. */
const RETRY_MS = 60 * 60_000, RETRY_MAX_MS = 24 * RETRY_MS;
/** The longest photo address kept. */
export const PHOTO_URL_MAX = 1000;

const WORKER: Actor = { door: "system", id: null, label: "store" };

/** An address still to fetch: when it was last tried, and how many tries in a row failed. */
type Waiting = { url: string; triedAt: string | null; failures: number };
type WaitingByItem = Record<string, Waiting>;
const keyOf = (source: string) => `store.photos.${source}`;

async function readWaiting(q: Tx | typeof db, source: string): Promise<WaitingByItem> {
  const [row] = await q.select({ value: setting.value }).from(setting).where(eq(setting.key, keyOf(source)));
  return (row?.value as { waiting?: WaitingByItem } | undefined)?.waiting ?? {};
}
async function writeWaiting(tx: Tx, source: string, waiting: WaitingByItem): Promise<void> {
  await tx.insert(setting).values({ key: keyOf(source), value: { waiting } }).onConflictDoUpdate({ target: setting.key, set: { value: { waiting }, updatedAt: new Date() } });
}

/** A photo's address as a source gave it: a plain https address, null for none, or undefined when it gave nothing the portal can use. */
export function photoAddress(raw: unknown): string | null | undefined {
  if (raw === null) return null;
  if (typeof raw !== "string" || raw.length > PHOTO_URL_MAX) return undefined;
  try {
    const u = new URL(raw);
    const url = u.toString();
    return u.protocol === "https:" && u.username === "" && u.password === "" && u.port === "" && url.length <= PHOTO_URL_MAX ? url : undefined;
  } catch {
    return undefined;
  }
}

/**
 * In the catalog's save, under its lock: what each item's photo is at the source now. An item with none loses the copy it
 * had; one whose address isn't the kept photo's waits to be fetched, keeping its old photo until then. An item left out
 * of `now` is left as it was. A photo with no address isn't a copy, and is never taken away here. Answers how many went.
 */
export async function noteAddresses(tx: Tx, source: string, now: ReadonlyMap<string, string | null>): Promise<number> {
  const had = await readWaiting(tx, source);
  if (now.size === 0 && Object.keys(had).length === 0) return 0;
  const kept = now.size === 0 ? [] : await tx.select({ id: storeItem.id, photoId: storeItem.photoId, photoUrl: storeItem.photoUrl }).from(storeItem).where(inArray(storeItem.id, [...now.keys()]));
  const waiting: WaitingByItem = {};
  let removed = 0;
  for (const i of kept) {
    const url = now.get(i.id)!;
    if (url === null) {
      if (i.photoUrl === null) continue;
      await tx.update(storeItem).set({ photoId: null, photoUrl: null }).where(eq(storeItem.id, i.id));
      if (i.photoId) { await tx.delete(storePhoto).where(eq(storePhoto.id, i.photoId)); removed += 1; }
    } else if (url !== i.photoUrl) {
      const before = had[i.id];
      waiting[i.id] = before?.url === url ? before : { url, triedAt: null, failures: 0 };
    }
  }
  await writeWaiting(tx, source, waiting);
  return removed;
}

/** Whether an address may be tried now: never tried, or long enough after its last failure. */
function due(w: Waiting, now: Date): boolean {
  if (w.triedAt === null) return true;
  const since = now.getTime() - Date.parse(w.triedAt);
  return !(since >= 0) || since >= Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** Math.max(0, w.failures - 1));
}

/** The photo's bytes, or null: only a 200 from the address itself, in time, and never past the size limit, counted as they arrive. */
async function fetchPhoto(url: string): Promise<Uint8Array | null> {
  try {
    const res = await fetch(url, { redirect: "error", cache: "no-store", credentials: "omit", headers: { accept: "image/jpeg, image/png" }, signal: AbortSignal.timeout(PHOTO_TIMEOUT_MS) });
    if (res.status !== 200 || !res.body || Number(res.headers.get("content-length") ?? 0) > STORE_PHOTO_MAX_BYTES) {
      await res.body?.cancel().catch(() => undefined);
      return null;
    }
    const reader = res.body.getReader(), chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks);
      size += value.byteLength;
      if (size > STORE_PHOTO_MAX_BYTES) { await reader.cancel().catch(() => undefined); return null; }
      chunks.push(value);
    }
  } catch {
    return null; // a redirect, the time running out, or a connection that broke
  }
}

/**
 * One run's copies of the photos waiting, those never tried first: each fetched only from a host the plugin says is its
 * own, checked and stripped of its camera data as an upload is but for which way up it is (checkPhoto()), and saved with the item in one transaction
 * with its audit row, the photo it replaces deleted.
 */
export async function copyPhotos(plugin: Plugin, now: Date): Promise<{ copied: number; failed: number }> {
  const done = { copied: 0, failed: 0 };
  const owns = plugin.slots["store.catalog"]?.ownsPhotoHost;
  if (!owns) return done;
  const began = Date.now();
  const list = Object.entries(await readWaiting(db, plugin.key)).filter(([, w]) => due(w, now))
    .sort(([, a], [, b]) => (a.triedAt ?? "").localeCompare(b.triedAt ?? "")).slice(0, PHOTOS_A_RUN);
  for (const [itemId, { url }] of list) {
    if (Date.now() - began > RUN_MAX_MS) break;
    const bytes = photoAddress(url) === url && (await owns(new URL(url).hostname)) ? await fetchPhoto(url) : null;
    const photo = bytes ? checkPhoto(bytes, { turn: true }) : null;
    const saved = await savePhoto(plugin.key, itemId, url, photo?.ok ? photo : null, now);
    if (saved) done[photo?.ok ? "copied" : "failed"] += 1;
  }
  return done;
}

/** Keeps a fetched photo, or notes the failure (`photo` null). False, changing nothing, when the item's address moved on meanwhile. */
async function savePhoto(source: string, itemId: string, url: string, photo: { type: "jpeg" | "png"; bytes: Uint8Array } | null, now: Date): Promise<boolean> {
  return db.transaction(async (tx) => {
    // The catalog save's own lock: neither sees half of the other's work.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('store_sync'), hashtext(${source}))`);
    const { [itemId]: mine, ...others } = await readWaiting(tx, source);
    if (mine?.url !== url) return false;
    if (!photo) {
      await writeWaiting(tx, source, { ...others, [itemId]: { url, triedAt: now.toISOString(), failures: mine.failures + 1 } });
      return true;
    }
    const [item] = await tx.select({ photoId: storeItem.photoId }).from(storeItem).where(and(eq(storeItem.id, itemId), eq(storeItem.source, source), isNull(storeItem.goneAt))).for("update");
    await writeWaiting(tx, source, others);
    if (!item) return false;
    const [row] = await tx.insert(storePhoto).values({ heldBy: null, type: photo.type, size: photo.bytes.byteLength, bytes: Buffer.from(photo.bytes) }).returning({ id: storePhoto.id });
    await tx.update(storeItem).set({ photoId: row!.id, photoUrl: url, updatedAt: new Date() }).where(eq(storeItem.id, itemId));
    if (item.photoId) await tx.delete(storePhoto).where(eq(storePhoto.id, item.photoId));
    await writeAudit({ actor: WORKER, action: "store.photo.copied", targetType: "store_item", targetId: itemId,
      after: { source, type: photo.type, size: photo.bytes.byteLength, replaced: item.photoId !== null } }, tx);
    return true;
  });
}
