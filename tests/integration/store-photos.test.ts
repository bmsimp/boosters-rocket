import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { asc, eq } from "drizzle-orm";

// The portal's copy of a store plugin's item photos (issue #334; the store spec's sections 4 and 5), with the real Square
// plugin against its stand-in (tests/helpers/square-stub.ts). Square's photo hosts are a local server here: a request to
// one of them is sent there with everything else about it as the portal made it, so redirects, timeouts and bytes are real.
const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/square/hosts", () => ({ squareHosts: () => ({ api: stubBase.url, authorize: `${stubBase.url}/oauth2/authorize` }) }));
vi.mock("@/lib/connect/address", () => ({ connectRelayUrl: () => stubBase.url }));

import { asParent, asStaff, renderPage, signedOut, type Page } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { auditLog, setting, storeItem, storePhoto } from "@/lib/db/schema";
import { cleanUp } from "@/lib/jobs/cleanup";
import { checkPhoto } from "@/lib/store/photos";
import { runStoreJob } from "@/lib/store/job";
import { copyPhotos } from "@/lib/store/photo-copy";
import { syncCatalog } from "@/lib/store/sync";
import type { Plugin } from "@/plugins/types";
import { GET as parentPhotoRoute } from "@/app/(parent)/store/photos/[id]/route";
import { GET as staffPhotoRoute } from "@/app/staff/(app)/store/photos/[id]/route";
import StorePage from "@/app/(parent)/store/page";
import StoreItemPage from "@/app/(parent)/store/[itemId]/page";
import StoreItemsPage from "@/app/staff/(app)/store/items/page";
import { resetDb, seedStaff } from "../helpers/db";
import { FAMILY_A, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { makeTestStore, seedStoreItem } from "../helpers/store";
import { seedSquareConnected, startSquareStub, type SquareStub } from "../helpers/square-stub";
import { jpegWithExif, shirtPng } from "../e2e/store-photo";

const HOST = "items-images-production.s3.us-west-2.amazonaws.com";
const at = (name: string) => `https://${HOST}/files/${name}`;
const RED = shirtPng({ width: 4, height: 3 }), BLUE = shirtPng({ width: 6, height: 5 });
const MIN = 60_000, HOUR = 60 * MIN;
const START = Date.parse("2026-12-22T12:00:00Z");

let stub: SquareStub, photos: Server;
/** Each photo address asked for, in order, and what the photo server answers for it. */
let asked: string[] = [];
let answers: Map<string, (res: ServerResponse) => void>;
const real = globalThis.fetch;
const gives = (name: string, bytes: Uint8Array) => answers.set(`/files/${name}`, (res) => { res.writeHead(200, { "content-type": "image/jpeg" }); res.end(bytes); });

beforeAll(async () => {
  stub = await startSquareStub(); stubBase.url = stub.base;
  photos = createServer((req, res) => { const a = answers.get(req.url!); if (a) a(res); else { res.writeHead(404); res.end(); } });
  await new Promise<void>((ok) => photos.listen(0, "127.0.0.1", ok));
});
afterAll(async () => { photos.closeAllConnections(); await new Promise((ok) => photos.close(ok)); await stub.close(); });

let a: SeededParent, admin: Awaited<ReturnType<typeof seedStaff>>;
beforeEach(async () => {
  await resetDb();
  signedOut();
  stub.reset();
  asked = []; answers = new Map();
  const port = (photos.address() as AddressInfo).port;
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith(stub.base)) return real(input, init);
    asked.push(url);
    return real(`http://127.0.0.1:${port}${new URL(url).pathname}`, init);
  });
  a = await seedSignedInParent(FAMILY_A);
  admin = await seedStaff({ email: "admin@club.org", name: "Dana Lee", admin: true });
  await db.insert(setting).values([{ key: "store.where", value: { where: "square" } }, { key: "plugins.on", value: ["square"] }])
    .onConflictDoNothing();
  await db.update(setting).set({ value: ["square"] }).where(eq(setting.key, "plugins.on"));
  await seedSquareConnected();
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** Points the shirt's image at an address, or takes its image away. */
function shirtPhoto(url: string | null): void {
  const shirt = stub.objects.find((o) => o.id === "ITEMSHIRT") as { item_data: { image_ids: string[] } };
  const image = stub.objects.find((o) => o.id === "IMGSHIRT") as { image_data: { url: string } };
  shirt.item_data.image_ids = url === null ? [] : ["IMGSHIRT"];
  if (url !== null) image.image_data.url = url;
}
const shirt = async () => (await db.select().from(storeItem).where(eq(storeItem.sourceId, "ITEMSHIRT")))[0]!;
const kept = () => db.select().from(storePhoto);
const run = (ms: number) => runStoreJob(new Date(START + ms));
const parentPhoto = (id: string) => parentPhotoRoute(new Request(`http://localhost/store/photos/${id}`), { params: Promise.resolve({ id }) });
const staffPhoto = (id: string) => staffPhotoRoute(new Request(`http://localhost/staff/store/photos/${id}`), { params: Promise.resolve({ id }) });

describe("a Square item's photo", () => {
  it("is copied without its camera data and shown to staff and parents from the portal, a hidden item's to staff alone", async () => {
    const taken = jpegWithExif("GPS 40.7128 N 74.0060 W");
    shirtPhoto(at("shirt.jpeg")); gives("shirt.jpeg", taken);
    expect(await run(0)).toEqual({ ok: true });
    const item = await shirt();
    expect(item.photoId).not.toBeNull();
    const [photo] = await kept();
    expect(photo).toMatchObject({ id: item.photoId, type: "jpeg", heldBy: null });
    expect(photo!.bytes.includes("GPS 40.7128")).toBe(false);
    const checked = checkPhoto(taken);
    expect(checked.ok && Buffer.from(checked.bytes).equals(photo!.bytes)).toBe(true);
    expect((await db.select().from(auditLog).where(eq(auditLog.action, "store.photo.copied"))).map((r) => [r.targetId, r.after]))
      .toEqual([[item.id, { source: "square", type: "jpeg", size: photo!.bytes.byteLength, replaced: false }]]);

    // Hidden: staff see it, a parent can't open it.
    asStaff(admin);
    expect((await staffPhoto(photo!.id)).status).toBe(200);
    const staffPage = await renderPage(StoreItemsPage as Page, {});
    expect(staffPage).toContain(`/staff/store/photos/${photo!.id}`);
    asParent(a.identity);
    expect((await parentPhoto(photo!.id)).status).toBe(404);

    await db.update(storeItem).set({ shown: true }).where(eq(storeItem.id, item.id));
    const served = await parentPhoto(photo!.id);
    expect([served.status, served.headers.get("content-type")]).toEqual([200, "image/jpeg"]);
    const list = await renderPage(StorePage as Page, {}), one = await renderPage(StoreItemPage as Page, { params: { itemId: item.id } });
    for (const page of [list, one]) expect(page).toContain(`/store/photos/${photo!.id}`);
    for (const page of [staffPage, list, one]) expect(page).not.toMatch(/amazonaws|squarecdn|files\/shirt/);
  });

  it("is fetched once over many runs; a changed one replaces it, and a removed one goes", async () => {
    shirtPhoto(at("red.png")); gives("red.png", RED); gives("blue.png", BLUE);
    for (let i = 0; i < 4; i++) await run(i * 15 * MIN);
    expect(asked).toEqual([at("red.png")]);
    const first = (await shirt()).photoId!;

    shirtPhoto(at("blue.png"));
    for (let i = 4; i < 7; i++) await run(i * 15 * MIN);
    expect(asked).toEqual([at("red.png"), at("blue.png")]);
    const second = (await shirt()).photoId!;
    expect(second).not.toBe(first);
    expect((await kept()).map((p) => p.id)).toEqual([second]);

    shirtPhoto(null);
    await run(7 * 15 * MIN);
    expect(await shirt()).toMatchObject({ photoId: null, photoUrl: null, goneAt: null });
    expect(await kept()).toEqual([]);
    const reads = await db.select().from(auditLog).where(eq(auditLog.action, "store.catalog.read")).orderBy(asc(auditLog.id));
    expect(reads.at(-1)!.after).toMatchObject({ photosRemoved: 1 });
    expect(asked).toHaveLength(2);
  });

  const bad: [string, (res: ServerResponse) => void][] = [
    ["a redirect", (res) => { res.writeHead(302, { location: "/files/red.png" }); res.end(); }],
    ["a file that isn't JPEG or PNG", (res) => { res.writeHead(200, { "content-type": "image/png" }); res.end("<svg xmlns='http://www.w3.org/2000/svg'/>"); }],
    ["an error", (res) => { res.writeHead(500); res.end(RED); }],
  ];
  it.each(bad)("%s: the item keeps the photo it had, and the read succeeds", async (_what, answer) => {
    shirtPhoto(at("red.png")); gives("red.png", RED);
    await run(0);
    const before = (await shirt()).photoId;
    expect(before).not.toBeNull();
    shirtPhoto(at("next.png")); answers.set("/files/next.png", answer);
    expect(await run(15 * MIN)).toEqual({ ok: true });
    expect(asked).toEqual([at("red.png"), at("next.png")]);
    expect((await shirt()).photoId).toBe(before);
    expect(await kept()).toHaveLength(1);
  });

  it("a file that says it is over 5 MB is given up before its bytes, and one that doesn't as soon as they pass it", async () => {
    const hungUp: number[] = [];
    let sent = 0;
    shirtPhoto(at("says.png"));
    answers.set("/files/says.png", (res) => { res.writeHead(200, { "content-length": String(6 * 1024 * 1024) }); res.write(RED); const t = Date.now(); res.on("close", () => hungUp.push(Date.now() - t)); }); // the rest never comes
    expect(await run(0)).toEqual({ ok: true });
    await vi.waitFor(() => expect(hungUp).toHaveLength(1));
    expect(hungUp[0]).toBeLessThan(5_000); // not the 10 seconds a photo may take
    shirtPhoto(at("endless.png"));
    answers.set("/files/endless.png", (res) => {
      res.writeHead(200); res.write(RED);
      const more = Buffer.alloc(256 * 1024);
      const go = () => { while (!res.destroyed) { sent += more.length; if (!res.write(more)) { res.once("drain", go); return; } } };
      go();
    });
    expect(await run(15 * MIN)).toEqual({ ok: true });
    expect(sent).toBeGreaterThan(5 * 1024 * 1024);
    expect(sent).toBeLessThan(30 * 1024 * 1024); // what the sockets hold past the limit, never ten seconds of it
    expect(asked).toEqual([at("says.png"), at("endless.png")]);
    expect(await kept()).toEqual([]);
  });

  it("keeps which way up a phone's photo is, and nothing else of its EXIF", async () => {
    // Orientation 6 (turned a quarter), after a tag naming the camera, little-endian as many phones write it.
    const tiff = Buffer.from("49492a0008000000" + "0200" + "0f0102000400000041434d45" + "120103000100000006000000" + "00000000", "hex");
    const exif = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff, Buffer.from("GPS 40.7128 N", "latin1")]);
    const plain = Buffer.from(jpegWithExif("x"));
    const len = Buffer.alloc(2); len.writeUInt16BE(exif.length + 2);
    shirtPhoto(at("tall.jpeg")); gives("tall.jpeg", Buffer.concat([plain.subarray(0, 2), Buffer.from([0xff, 0xe1]), len, exif, plain.subarray(2)]));
    await run(0);
    const bytes = (await kept())[0]!.bytes;
    expect(bytes.toString("hex")).toContain("ffe10022" + "457869660000" + "4d4d002a00000008" + "0001" + "011200030000000100060000" + "00000000");
    expect(bytes.toString("latin1").match(/Exif/g)).toHaveLength(1);
    expect(bytes.toString("latin1")).not.toMatch(/ACME|GPS/);
  });

  it("one that takes too long is given up, and the read succeeds", async () => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => timeout(ms === 10_000 ? 150 : ms));
    shirtPhoto(at("slow.png")); answers.set("/files/slow.png", (res) => { res.writeHead(200); res.write(RED.slice(0, 10)); }); // begun, never ended
    expect(await run(0)).toEqual({ ok: true });
    expect(asked).toEqual([at("slow.png")]);
    expect((await shirt()).photoId).toBeNull();
  });

  it("an address off Square's hosts is never fetched, and takes no photo away", async () => {
    shirtPhoto(at("red.png")); gives("red.png", RED);
    await run(0);
    const before = (await shirt()).photoId;
    for (const [i, url] of ["https://evil.example/files/red.png", `http://${HOST}/files/blue.png`, `https://${HOST}.evil.example/files/red.png`, `https://${HOST}:8443/files/red.png`].entries()) {
      shirtPhoto(url);
      expect(await run((i + 1) * 15 * MIN)).toEqual({ ok: true });
    }
    // An image Square's answer names and doesn't give is not "no photo" either.
    stub.objects = stub.objects.filter((o) => o.id !== "IMGSHIRT");
    await run(6 * 15 * MIN);
    expect(asked).toEqual([at("red.png")]);
    expect((await shirt()).photoId).toBe(before);
  });

  it("one that failed is tried again after an hour, then two, not at every run", async () => {
    shirtPhoto(at("late.png"));
    for (let i = 0; i < 4; i++) await run(i * 15 * MIN);
    expect(asked).toHaveLength(1);
    await run(HOUR);
    expect(asked).toHaveLength(2);
    await run(2 * HOUR);
    expect(asked).toHaveLength(2);
    gives("late.png", RED);
    await run(3 * HOUR);
    expect(asked).toHaveLength(3);
    expect((await shirt()).photoId).not.toBeNull();
  });

  it("a slow fetch never replaces a newer address's photo", async () => {
    shirtPhoto(at("old.png"));
    // While the old photo is on its way, the next read finds another address (the store job in another process).
    answers.set("/files/old.png", (res) => {
      shirtPhoto(at("new.png")); gives("new.png", BLUE);
      void run(15 * MIN).then(() => { res.writeHead(200); res.end(RED); });
    });
    await run(0);
    expect(asked).toEqual([at("old.png"), at("new.png")]);
    const [photo] = await kept();
    expect(await kept()).toHaveLength(1);
    expect(await shirt()).toMatchObject({ photoId: photo!.id, photoUrl: at("new.png") });
    expect(photo!.bytes.equals(Buffer.from((checkPhoto(BLUE) as { bytes: Uint8Array }).bytes))).toBe(true);
  });

  it("stays through the daily clean-up however old it is", async () => {
    shirtPhoto(at("red.png")); gives("red.png", RED);
    await run(0);
    await db.update(storePhoto).set({ uploadedAt: new Date(START - 400 * 24 * HOUR) });
    await db.transaction((tx) => cleanUp(tx, new Date(START)));
    expect((await kept()).map((p) => p.id)).toEqual([(await shirt()).photoId]);
  });
});

it("the core fetches only from hosts the plugin says are its own, and none for a plugin that names none", async () => {
  const t = makeTestStore();
  t.catalog = ["mine", "other"].map((n) => ({ sourceId: n, name: n, description: "", options: [{ sourceId: `${n}-1`, name: "One size", priceCents: 900 }], photoUrl: `https://${n}.example/files/red.png` }));
  gives("red.png", RED);
  await syncCatalog(t.plugin);
  expect(await copyPhotos(t.plugin, new Date(START))).toEqual({ copied: 0, failed: 0 });
  expect(asked).toEqual([]);
  const owning: Plugin = { ...t.plugin, slots: { ...t.plugin.slots, "store.catalog": { ...t.plugin.slots["store.catalog"]!, ownsPhotoHost: async (host) => host === "mine.example" } } };
  expect(await copyPhotos(owning, new Date(START))).toEqual({ copied: 1, failed: 1 });
  expect(asked).toEqual(["https://mine.example/files/red.png"]);
  expect((await db.select().from(storeItem).where(eq(storeItem.sourceId, "other")))[0]!.photoId).toBeNull();
});

it("a source that gives no photo address, as QuickBooks, leaves its items' photos as staff set them", async () => {
  const mug = await seedStoreItem({ name: "Mug", source: "teststore", sourceId: "mug", options: [{ name: "One size", priceCents: 900, sourceId: "mug-1" }] });
  const [photo] = await db.insert(storePhoto).values({ type: "png", size: 3, bytes: Buffer.from([1, 2, 3]) }).returning({ id: storePhoto.id });
  await db.update(storeItem).set({ photoId: photo!.id }).where(eq(storeItem.id, mug.itemId));
  const t = makeTestStore();
  t.catalog = [{ sourceId: "mug", name: "Mug 2026", description: "", options: [{ sourceId: "mug-1", name: "One size", priceCents: 950 }] }];
  expect(await syncCatalog(t.plugin)).toMatchObject({ ok: true, items: 1 });
  expect((await db.select().from(storeItem).where(eq(storeItem.id, mug.itemId)))[0]).toMatchObject({ name: "Mug 2026", photoId: photo!.id, photoUrl: null });
  expect(await db.select().from(setting).where(eq(setting.key, "store.photos.teststore"))).toEqual([]);
});
