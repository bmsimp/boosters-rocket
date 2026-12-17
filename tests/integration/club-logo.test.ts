import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { asc, like } from "drizzle-orm";
import { asParent, asStaff, pageOutcome, renderPage, signedOut } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { env } from "@/env";
import { auditLog, clubLogo, role, roleAssignment, roleRule, setting } from "@/lib/db/schema";
import { AccessDenied } from "@/lib/guards";
import { getClubSettings } from "@/lib/settings/club";
import { ICONS, iconVersion, type IconName } from "@/lib/pwa/icons";
import { forgetRenderedIcons, renderIcon } from "@/lib/pwa/icon-render";
import { pngPixels } from "@/lib/pwa/png-pixels";
import { CHOOSE_A_PICTURE, LOGO_REMOVED, LOGO_SAVED, NOT_A_PICTURE, PICTURE_TOO_BIG } from "@/lib/settings/club-logo-rules";
import { removeLogoAction, saveLogoBehindAction } from "@/app/staff/(app)/settings/club/actions";
import { POST } from "@/app/staff/(app)/settings/club/logo/route";
import { GET as iconRoute } from "@/app/icons/[name]/route";
import ClubSettingsPage from "@/app/staff/(app)/settings/club/page";
import ClubEditPage from "@/app/staff/(app)/settings/club/edit/page";
import ParentSignIn from "@/app/sign-in/page";
import StaffSignIn from "@/app/staff/sign-in/page";
import StaffLayout from "@/app/staff/(app)/layout";
import ParentLayout from "@/app/(parent)/layout";
import { resetDb, seedStaff } from "../helpers/db";
import { FAMILY_A, seedSignedInParent } from "../helpers/parent";
import { jpegFromPhone, logoPng, pngSaying } from "../helpers/pictures";

/** A club's own logo (issue 195): who may save it, what is refused, what is kept, and where it shows. */
const CLUB = { name: "Lakeside Band", shortName: "LB", color: "#5b2a86", treasurerEmail: null, timeZone: "UTC" };
const PNG = logoPng(64, 64);
const textOf = (html: string) => html.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replaceAll("&#x27;", "'");

async function staffWith(pattern: string) {
  const s = await seedStaff({ email: "pat@club.example", name: "Pat" });
  const [r] = await db.insert(role).values({ key: "r", name: "Role" }).returning();
  await db.insert(roleRule).values({ roleId: r!.id, kind: "include", pattern });
  await db.insert(roleAssignment).values({ roleId: r!.id, staffUserId: s.id });
  asStaff(s);
  return s;
}
async function upload(bytes: Uint8Array, o: { behind?: string | null; origin?: string | null; length?: string | null } = {}) {
  const headers = new Headers({ "content-type": "application/octet-stream" });
  const origin = o.origin === undefined ? new URL(env.APP_URL).origin : o.origin, length = o.length === undefined ? String(bytes.byteLength) : o.length;
  if (origin !== null) headers.set("origin", origin);
  if (length !== null) headers.set("content-length", length);
  const res = await POST(new Request(`http://localhost/staff/settings/club/logo${o.behind === null ? "" : `?behind=${o.behind ?? "white"}`}`, { method: "POST", headers, body: bytes as Uint8Array<ArrayBuffer>, duplex: "half" } as RequestInit));
  expect(res.headers.get("cache-control")).toBe("no-store");
  return { status: res.status, body: await res.json() as { ok: boolean; message?: string; errors?: string[] } };
}
const ask = (name: string, o: { v?: string; headers?: Record<string, string> } = {}) =>
  iconRoute(new Request(`http://portal.example/icons/${name}${o.v === undefined ? "" : `?v=${o.v}`}`, { headers: o.headers }), { params: Promise.resolve({ name }) });
const bytesOf = async (r: Response) => Buffer.from(await r.arrayBuffer());
const kept = () => db.select().from(clubLogo);
const logoAudits = () => db.select().from(auditLog).where(like(auditLog.action, "settings.club.logo.%")).orderBy(asc(auditLog.id));
const version = async () => iconVersion(await getClubSettings());

describe("the club's logo", () => {
  let network: string[], spy: { mockRestore(): void };
  beforeEach(async () => {
    await resetDb();
    forgetRenderedIcons();
    await db.insert(setting).values({ key: "club", value: CLUB });
    network = [];
    spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith("data:")) return new Response(Buffer.from(url.slice(url.indexOf(",") + 1), "base64"));
      network.push(url);
      throw new Error(`no network in this test: ${url}`);
    });
  });
  afterEach(() => { spy.mockRestore(); expect(network).toEqual([]); });

  it("is saved, changed and removed, each with a new icon version and one audit row that holds no picture", async () => {
    const s = await staffWith("Settings.Club.ReadWrite");
    const versions = [await version()];
    expect(await upload(PNG)).toEqual({ status: 200, body: { ok: true, message: LOGO_SAVED } });
    versions.push(await version());
    expect(await saveLogoBehindAction("color")).toEqual({ ok: true, message: LOGO_SAVED });
    versions.push(await version());
    expect(await saveLogoBehindAction("color")).toEqual({ ok: true, message: LOGO_SAVED }); // nothing changed, nothing written
    expect(await upload(jpegFromPhone("x"), { behind: "color" })).toMatchObject({ status: 200 });
    versions.push(await version());
    expect(await kept()).toHaveLength(1);
    expect(await removeLogoAction()).toEqual({ ok: true, message: LOGO_REMOVED });
    expect(await removeLogoAction()).toEqual({ ok: true, message: LOGO_REMOVED });
    expect(new Set(versions).size).toBe(4);
    expect(await version()).toBe(versions[0]); // as it was before
    expect(await kept()).toEqual([]);

    const rows = await logoAudits();
    expect(rows.map((r) => [r.action, (r.before as { type: string; behind: string } | null)?.behind ?? null, (r.after as { type: string; behind: string } | null)?.behind ?? null])).toEqual([
      ["settings.club.logo.save", null, "white"], ["settings.club.logo.save", "white", "color"], ["settings.club.logo.save", "color", "color"], ["settings.club.logo.remove", "color", null]]);
    expect(rows[0]).toMatchObject({ actorId: s.id, permission: "Settings.Club.ReadWrite", after: { type: "png", size: PNG.byteLength, width: 64, height: 64, behind: "white" } });
    for (const r of rows) expect(Object.keys({ ...(r.before as object), ...(r.after as object) }).sort()).toEqual(["behind", "height", "size", "type", "width"]);
  });

  it("refuses anything but a PNG or JPEG of a size it can draw, and keeps nothing", async () => {
    await staffWith("Settings.Club.ReadWrite");
    const not = { status: 400, body: { ok: false, errors: [NOT_A_PICTURE] } };
    expect(await upload(new Uint8Array(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>")))).toEqual(not);
    expect(await upload(new Uint8Array(Buffer.from("GIF89a, renamed logo.png")))).toEqual(not);
    expect(await upload(PNG.subarray(0, 60))).toEqual(not); // cut off
    expect(await upload(pngSaying(2049, 10))).toEqual(not);
    expect(await upload(pngSaying(10, 60_000))).toEqual(not);
    expect(await upload(new Uint8Array())).toEqual({ status: 400, body: { ok: false, errors: [CHOOSE_A_PICTURE] } });
    expect(await upload(PNG, { length: String(5 * 1024 * 1024 + 1) })).toEqual({ status: 413, body: { ok: false, errors: [PICTURE_TOO_BIG] } });
    expect((await upload(new Uint8Array(200), { length: "100" })).status).toBe(413); // longer than it said
    expect((await upload(PNG, { length: null })).status).toBe(411);
    for (const behind of [null, "red", ""]) expect((await upload(PNG, { behind })).status).toBe(400);
    for (const odd of ["red", null, {}, ["white"]]) expect(await saveLogoBehindAction(odd as never)).toMatchObject({ ok: false });
    expect(await saveLogoBehindAction("white")).toEqual({ ok: false, errors: [CHOOSE_A_PICTURE] });
    expect(await kept()).toEqual([]);
    expect(await logoAudits()).toEqual([]);
  });

  it("is only for staff who may change club settings, from the portal's own pages", async () => {
    signedOut();
    expect((await upload(PNG)).status).toBe(403);
    await staffWith("Settings.Club.Read");
    expect((await upload(PNG)).status).toBe(403);
    expect((await db.select().from(auditLog)).at(-1)).toMatchObject({ action: "access.refused", permission: "Settings.Club.ReadWrite" });
    await expect(saveLogoBehindAction("white")).rejects.toBeInstanceOf(AccessDenied);
    await expect(removeLogoAction()).rejects.toBeInstanceOf(AccessDenied);
    expect(await pageOutcome(ClubEditPage)).toEqual({ redirect: "/refused" });
    asStaff(await seedStaff({ email: "ada@club.example", name: "Ada", admin: true }));
    for (const origin of ["https://elsewhere.example", null, "null"]) expect((await upload(PNG, { origin })).status).toBe(403);
    expect(await kept()).toEqual([]);
  });

  it("keeps and serves nothing of where a photo was taken", async () => {
    await staffWith("Settings.Club.ReadWrite");
    await upload(jpegFromPhone("GPS 41.8781 N 87.6298 W"));
    const served = await ask("logo", { v: (await kept())[0]!.version });
    expect(served.headers.get("content-type")).toBe("image/jpeg");
    for (const bytes of [(await kept())[0]!.bytes, await bytesOf(served)]) expect(bytes.includes("GPS")).toBe(false);
  });

  it("is public at its own address, kept for good by its version, and a 404 while there is none", async () => {
    await staffWith("Settings.Club.ReadWrite");
    const none = await ask("logo");
    expect([none.status, none.headers.get("cache-control")]).toEqual([404, "no-store"]);
    await upload(PNG);
    signedOut();
    const v = (await getClubSettings()).logo!.version;
    const res = await ask("logo", { v });
    expect(Object.fromEntries(["content-type", "x-content-type-options", "cache-control", "etag"].map((h) => [h, res.headers.get(h)])))
      .toEqual({ "content-type": "image/png", "x-content-type-options": "nosniff", "cache-control": "public, max-age=31536000, immutable", etag: `"${v}"` });
    expect((await ask("logo", { v: "old" })).headers.get("cache-control")).toBe("no-cache");
    expect((await ask("logo", { headers: { "if-none-match": `"${v}"` } })).status).toBe(304);
    // The bytes are held between asks, but never past a change or a removal.
    const again = await bytesOf(await ask("logo", { v }));
    expect(again.equals((await kept())[0]!.bytes)).toBe(true);
    await db.update(clubLogo).set({ type: "jpeg", bytes: Buffer.from(jpegFromPhone("x")), version: "0123456789abcdef", width: 24, height: 12 });
    const changed = await ask("logo");
    expect([changed.headers.get("content-type"), changed.headers.get("etag")]).toEqual(["image/jpeg", `"0123456789abcdef"`]);
    await db.delete(clubLogo);
    expect((await ask("logo", { v })).status).toBe(404);
  });

  it("is read with the club's settings as its facts alone, never its bytes", async () => {
    await staffWith("Settings.Club.ReadWrite");
    await upload(PNG, { behind: "color" });
    expect((await getClubSettings()).logo).toEqual({ version: expect.stringMatching(/^[0-9a-f]{16}$/), type: "png", width: 64, height: 64, behind: "color" });
  });

  const icons = Object.entries(ICONS) as [IconName, (typeof ICONS)[IconName]][];
  it.each([["white", "ffffff"], ["color", "5b2a86"]] as const)("is drawn on %s on every icon: opaque, whole, and clear of what a phone crops", async (behind, ground) => {
    await staffWith("Settings.Club.ReadWrite");
    for (const [width, height] of [[64, 64], [400, 20], [20, 400]] as const) {
      const letters = new Map<string, Buffer>();
      await removeLogoAction();
      for (const [name] of icons) letters.set(name, await bytesOf(await ask(name)));
      await upload(logoPng(width, height), { behind });
      const v = await version();
      for (const [name, icon] of icons) {
        const res = await ask(name, { v });
        expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable"); // the logo itself, not a stand-in
        const png = await bytesOf(res);
        expect(png.equals(letters.get(name)!)).toBe(false);
        const { channels, pixels, ...size } = pngPixels(png);
        expect(size).toEqual({ width: icon.size, height: icon.size });
        let inked = 0, farthest = 0, left: number = icon.size, right = 0, top: number = icon.size, bottom = 0;
        for (let y = 0; y < icon.size; y++) for (let x = 0; x < icon.size; x++) {
          const at = (y * icon.size + x) * channels;
          if (channels === 4 && pixels[at + 3] !== 255) throw new Error(`${name} is see-through at ${x},${y}`);
          if (pixels.toString("hex", at, at + 3) === ground) continue;
          inked++;
          farthest = Math.max(farthest, Math.hypot(x + 0.5 - icon.size / 2, y + 0.5 - icon.size / 2));
          left = Math.min(left, x); right = Math.max(right, x + 1); top = Math.min(top, y); bottom = Math.max(bottom, y + 1);
        }
        expect(inked, name).toBeGreaterThan(0);
        if (icon.cropped) expect(farthest, `${name} ${width}x${height}`).toBeLessThanOrEqual(icon.size * 0.4);
        // Centered, and its corners (drawn in ink) are there: nothing is cropped or stretched.
        expect(Math.abs(left + right - icon.size), name).toBeLessThanOrEqual(2);
        expect(Math.abs(top + bottom - icon.size), name).toBeLessThanOrEqual(2);
        const box = icon.cropped ? 0.79 / Math.hypot(width, height) : icon.mark / Math.max(width, height);
        expect(Math.abs(right - left - box * width * icon.size), `${name} ${width}x${height} is ${right - left} wide`).toBeLessThanOrEqual(2);
        expect(Math.abs(bottom - top - box * height * icon.size), `${name} ${width}x${height} is ${bottom - top} tall`).toBeLessThanOrEqual(2);
      }
    }
  }, 60_000);

  it("a JPEG is drawn too, and so is a white logo on white", async () => {
    await staffWith("Settings.Club.ReadWrite");
    for (const picture of [jpegFromPhone("x"), logoPng(64, 64, [255, 255, 255])]) {
      await upload(picture);
      expect((await renderIcon("icon-192.png", await getClubSettings())).degraded).toBe(false);
    }
  });

  it("falls back to the short name, kept by nobody, when the logo can't be drawn", async () => {
    await staffWith("Settings.Club.ReadWrite");
    const letters = await bytesOf(await ask("icon-192.png"));
    await upload(pngSaying(64, 64)); // a PNG that reads through, with no picture in it
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await ask("icon-192.png", { v: await version() });
    logged.mockRestore();
    expect([res.status, res.headers.get("cache-control"), res.headers.get("etag")]).toEqual([200, "no-store", null]);
    expect((await bytesOf(res)).equals(letters)).toBe(true);
  });

  it("replaces the short name in the club bar on parent, staff and sign-in pages, and goes when it is removed", async () => {
    const parent = await seedSignedInParent(FAMILY_A);
    const bars = async () => {
      const out: string[] = [];
      asParent(parent.identity);
      out.push(await renderPage(ParentLayout as never, { children: null } as never));
      signedOut();
      out.push(await renderPage(ParentSignIn), await renderPage(StaffSignIn));
      asStaff(staff);
      out.push(await renderPage(StaffLayout as never, { children: null } as never));
      return out.map((html) => /<header class="bar[\s\S]*?<\/header>/.exec(html)![0]);
    };
    const staff = await staffWith("Settings.Club.ReadWrite");
    const before = await bars();
    for (const bar of before) expect(bar).toContain('<span class="monogram" aria-hidden="true">LB</span>');
    await upload(logoPng(300, 100), { behind: "color" });
    const v = (await getClubSettings()).logo!.version;
    for (const bar of await bars()) {
      expect(bar).toContain(`<span class="monogram monogram-logo" data-behind="color" aria-hidden="true"><img src="/icons/logo?v=${v}" alt="" width="300" height="100"/></span>`);
      expect(bar).not.toContain(">LB<");
    }
    await removeLogoAction();
    expect(await bars()).toEqual(before);
  });

  it("the Club pages say what is set, in the approved words", async () => {
    await staffWith("Settings.Club.*");
    const none = textOf(await renderPage(ClubSettingsPage));
    expect(none).toContain("Logo None, so the short name shows");
    expect(none).toContain("#5b2a86 , which sets the color of buttons, links and tabs");
    expect(none).toContain("Set. Configure to change the club's name, logo, color, treasurer email or time zone.");
    const blank = textOf(await renderPage(ClubEditPage));
    for (const words of ["Short name (up to 4 letters, shown until you add a logo)", "The buttons and tabs this color gives. Whatever color you pick", "Club logo", "A PNG or JPEG. A square one fills the app icon best.", "Behind the logo", "White", "The club's color", "Save the logo"]) expect(blank).toContain(words);
    expect(blank).not.toContain("Remove the logo");
    await upload(PNG);
    expect(await renderPage(ClubSettingsPage)).toContain('alt="Lakeside Band&#x27;s logo"');
    const edit = textOf(await renderPage(ClubEditPage));
    for (const words of ["At the top of every page, and as the app icon.", "Remove the logo?", "Every page and the app icon go back to your short name.", "Keep it"]) expect(edit).toContain(words);
  });
});
