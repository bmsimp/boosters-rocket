import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import { asParent, asStaff, pageOutcome, type Page } from "../helpers/signed-in";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { shopOrderPath } from "@/lib/store/shop-link";
import { auditLog, authProvider, parentEmailChange, registrationAsk, role, roleAssignment, roleRule, setting, staffSigninToken, storeBuyer, storeItem, storeOrder } from "@/lib/db/schema";
import { stopEmailsLink } from "@/lib/parents/message-emails";
import { hashEmailLinkToken } from "@/lib/parents/email-link";
import { hashAskToken } from "@/lib/registration/ask";
import { registrationShown, turnRegistrationOff, turnRegistrationOn } from "@/lib/registration/link-settings";
import { clubToday } from "@/lib/settings/club";
import { INSTALLED, PLUGINS_ON_KEY } from "@/plugins";
import { AccessDenied, guardOf } from "@/lib/guards";
import { can, effectivePermissions } from "@/lib/permissions/effective";
import { ADMIN_ONLY, type Permission } from "@/lib/permissions/registry";
import { resetDb, seedStaff, seedWorkingMail } from "../helpers/db";
import { seedStaffLink, seedStaffPassword } from "../helpers/staff-door";
import { moneyMarkers, seedTwoFamilies, type SeededParent } from "../helpers/parent";
import { seedParentSettings } from "../helpers/roster-cache";
import { openPublicShop, storeIsAt } from "../helpers/public-shop";
import { seedStoreItem } from "../helpers/store";
import { mintLink, unknownToken } from "../helpers/signin-links";
import { providersOn } from "../helpers/connected-accounts";
import { STAFF_SIGNIN_COPY } from "@/lib/staff/signin/copy";
import { hashStaffLink } from "@/lib/staff/signin/links";
import { PORTAL_SIGNIN_SETTING } from "@/lib/staff/signin/state";

/**
 * Three of the v1 spec's privacy invariants (§12), checked for everything on disk rather than page by page:
 *
 *   2. Every staff handler declares a permission (§7), and a test calls each one without it and expects a refusal.
 *      tests/integration/invariants.test.ts reads that every exported staff action is wrapped in staffAction() with a
 *      permission; here each one is called by a staff member who holds every other permission a role can hold, and by
 *      a parent, and must be refused before it runs, with the refusal audited.
 *   3. Parent pages refuse staff sessions, and staff pages refuse parent sessions: each page is asked for with the
 *      other door's session only, an Admin's at that, and must send the visitor to its own door's sign-in.
 *   4. Public pages (sign-in, the refusal, errors) contain no family data: each is rendered with no session against a
 *      database holding two families, and must show none of either family's names, ids, addresses or amounts.
 */
const root = path.resolve(__dirname, "../..");
const filesUnder = (dir: string) => readdirSync(path.join(root, dir), { recursive: true }).map((f) => `${dir}/${String(f).replaceAll("\\", "/")}`);
const startsWithUseServer = (source: string) => /^(["'])use server\1/.test(source.replace(/^﻿/, "").replace(/^(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/, ""));

// A plugin's staff actions live in its folder (slice P7 of the accounting plugin spec), held to the same invariant.
const staffActionModules = [...filesUnder("src/app/staff"), ...filesUnder("src/plugins").filter((f) => !f.includes("/parent/"))].filter((f) => /\.tsx?$/.test(f) && startsWithUseServer(readFileSync(path.join(root, f), "utf8")));
const staffPages = filesUnder("src/app/staff/(app)").filter((f) => /\/page\.tsx$/.test(f));
const parentPages = filesUnder("src/app/(parent)").filter((f) => /\/page\.tsx$/.test(f));

const load = async (file: string): Promise<Page> => ((await import(path.join(root, file))) as { default: Page }).default;
/** Any value for each dynamic segment: the guard is the page's first line, so no id is ever looked at. */
const dummyParams = (file: string) => Object.fromEntries([...file.matchAll(/\[(?:\.\.\.)?([^\]]+)\]/g)].map((m) => [m[1]!, "00000000-0000-4000-8000-000000000000"]));

async function staffHolding(email: string, include: string[], exclude: string[] = []) {
  const s = await seedStaff({ email, name: email });
  const [r] = await db.insert(role).values({ key: `role-${email}`, name: email }).returning();
  await db.insert(roleRule).values([...include.map((pattern) => ({ roleId: r!.id, kind: "include" as const, pattern })),
    ...exclude.map((pattern) => ({ roleId: r!.id, kind: "exclude" as const, pattern }))]);
  await db.insert(roleAssignment).values({ roleId: r!.id, staffUserId: s.id });
  return s;
}

type StaffAction = { file: string; name: string; fn: (...a: never[]) => Promise<unknown>; permission: Permission; plugin?: string };
async function staffActions(): Promise<StaffAction[]> {
  const found: StaffAction[] = [];
  for (const file of staffActionModules) {
    const mod = (await import(path.join(root, file))) as Record<string, unknown>;
    for (const [name, fn] of Object.entries(mod)) {
      const g = guardOf(fn);
      // staffSelfAction: a staff member's own record, with no permission to hold back (src/lib/guards.ts).
      if (typeof fn === "function" && g?.door === "staff" && g.permission) found.push({ file, name, fn: fn as StaffAction["fn"], permission: g.permission as Permission, plugin: (g as { plugin?: string }).plugin });
    }
  }
  return found;
}

/**
 * Every installed plugin on, so a plugin's actions and pages reach their permission check (off, they answer Not found
 * or refuse before it). Of kinds held one at a time (a store), only the first listed counts: a second store plugin's are
 * checked by its own tests.
 */
/**
 * One plugin of a kind counts at a time (two store plugins are installed: Square and Stripe), so before a plugin's own
 * action or page is tried, that plugin goes first in `plugins.on`, and it is the one that counts.
 */
async function pluginFirst(key: string | undefined): Promise<void> {
  if (!key) return;
  const keys = [key, ...INSTALLED.map((p) => p.key).filter((k) => k !== key)];
  await db.update(setting).set({ value: keys }).where(eq(setting.key, PLUGINS_ON_KEY));
}

/** The plugin whose manifest names this staff page (src/app/staff/(app)/<path>/page.tsx), if any. */
const pluginOfPage = (file: string): string | undefined => {
  const route = file.replace(/^src\/app\/staff\/\(app\)/, "/staff").replace(/\/page\.tsx$/, "");
  return INSTALLED.find((p) => p.pages.some((pg) => pg.door === "staff" && pg.path === route))?.key;
};

async function resetWithPluginsOn(): Promise<void> {
  await resetDb();
  const keys = INSTALLED.map((p) => p.key);
  await db.insert(setting).values({ key: PLUGINS_ON_KEY, value: keys }).onConflictDoUpdate({ target: setting.key, set: { value: keys } });
}

describe("invariant 2: every staff action is refused to whoever lacks its permission, before it runs", () => {
  let actions: StaffAction[];
  beforeAll(async () => { actions = await staffActions(); });
  beforeEach(resetWithPluginsOn);

  it("finds the staff actions on disk", () => {
    expect(staffActionModules.length).toBeGreaterThan(5);
    expect(actions.length).toBeGreaterThan(50);
  });

  it("refuses each to a staff member who holds every other permission a role can hold, and audits the refusal with the permission it needed", async () => {
    const unrefused: string[] = [];
    for (const [i, a] of actions.entries()) {
      // An Admin-only permission is never in a custom role, so the widest role there is lacks it; any other is left out by name.
      const s = await staffHolding(`staff${i}@club.org`, ["*"], ADMIN_ONLY.includes(a.permission) ? [] : [a.permission]);
      expect(can(await effectivePermissions(s.id), a.permission), `${a.permission} could not be left out of a role`).toBe(false);
      asStaff(s);
      await pluginFirst(a.plugin);
      const outcome = await a.fn().then(() => "ran", (e: unknown) => (e instanceof AccessDenied ? "refused" : `threw ${String(e)}`));
      if (outcome !== "refused") unrefused.push(`${a.file} → ${a.name} (${a.permission}) ${outcome}`);
      const refusals = await db.select().from(auditLog).where(and(eq(auditLog.action, "access.refused"), eq(auditLog.actorId, s.id)));
      expect(refusals.map((r) => r.permission), `${a.file} → ${a.name}`).toEqual([a.permission]);
    }
    expect(unrefused, "Every exported staff action is staffAction(\"Its.Permission\", ...): the guard refuses before the action reads its arguments.").toEqual([]);
  }, 120_000);

  it("refuses each to a parent's session, whatever family it holds", async () => {
    const { a } = await seedTwoFamilies();
    asParent(a.identity);
    const unrefused: string[] = [];
    for (const x of actions) {
      const outcome = await x.fn().then(() => "ran", (e: unknown) => (e instanceof AccessDenied ? "refused" : `threw ${String(e)}`));
      if (outcome !== "refused") unrefused.push(`${x.file} → ${x.name} ${outcome}`);
    }
    expect(unrefused).toEqual([]);
  }, 120_000);
});

describe("invariant 3: each door's pages refuse the other door's session", () => {
  beforeEach(resetWithPluginsOn);

  it("finds the pages of both doors", () => {
    expect(staffPages.length).toBeGreaterThan(20);
    expect(parentPages.length).toBeGreaterThan(5);
  });

  it("sends a signed-in parent who asks for a staff page to the staff sign-in, page by page", async () => {
    const { a } = await seedTwoFamilies();
    asParent(a.identity);
    for (const file of staffPages) {
      await pluginFirst(pluginOfPage(file));
      expect(await pageOutcome(await load(file), { params: dummyParams(file) }), file).toEqual({ redirect: "/staff/sign-in" });
    }
  }, 120_000);

  it("sends an Admin with no parent session who asks for a parent page to the parent sign-in, page by page", async () => {
    asStaff(await seedStaff({ email: "admin@club.org", admin: true }));
    for (const file of parentPages) {
      const outcome = await pageOutcome(await load(file), { params: dummyParams(file) });
      expect("redirect" in outcome && /^\/sign-in(\?|$)/.test(outcome.redirect), `${file}: ${JSON.stringify(outcome)}`).toBe(true);
    }
  }, 120_000);
});

describe("invariant 4: the public pages show no family data", () => {
  let a: SeededParent, b: SeededParent;
  // Mail working too, so the sign-in pages are ready and show their forms: the page a visitor meets.
  beforeAll(async () => { await resetDb(); ({ a, b } = await seedTwoFamilies()); await seedWorkingMail(); });

  /** Every public page there is: the two sign-in doors, the refusal, the not-found page and the error pages (the set-up and reset links' pages, which need a link, below). */
  const PUBLIC: { file: string; props?: object; shows?: string }[] = [
    { file: "src/app/sign-in/page.tsx" },
    // With a return address that names one family's form: the page still says nothing about it.
    { file: "src/app/sign-in/page.tsx", props: { searchParams: { next: "/forms/00000000-0000-4000-8000-000000000000" } } },
    // Back from Google or Microsoft (issue #423): the refusal, and a second step the address alone draws.
    { file: "src/app/sign-in/page.tsx", props: { searchParams: { account: "refused" } }, shows: "sign you in with that account" },
    { file: "src/app/sign-in/page.tsx", props: { searchParams: { account: "passkey-app", next: "/forms" } } },
    // "Set up or reset my password" (slice SI-3a): no token and no session; opening it shows the one form.
    { file: "src/app/sign-in/password/page.tsx", shows: 'type="email"' },
    { file: "src/app/staff/sign-in/page.tsx" },
    { file: "src/app/refused/page.tsx" },
    { file: "src/app/not-found.tsx" },
  ];
  /** The set-up and reset links' pages: each folder under src/app/sign-in, and the purpose of the link it opens. */
  const LINK_PAGES = [["set-up", "setup"], ["reset", "reset"]] as const;
  /** The page the link of a staff change of a sign-in email opens (issue #192): one question, no password to type. */
  const EMAIL_LINK_PAGE = "src/app/sign-in/email/[token]/page.tsx";
  /** The page the last line of a club message's email opens (issue #279): one question, naming nobody. */
  const STOP_EMAILS_PAGE = "src/app/sign-in/stop-emails/[token]/page.tsx";
  /** The two pages a new family registers on (issue #284): the club's link, and the one mailed to the address it typed. */
  const REGISTER_PAGES = ["src/app/sign-in/register/[token]/page.tsx", "src/app/sign-in/register/continue/[token]/page.tsx"] as const;
  const markers = () => [...a.markers, ...b.markers, ...moneyMarkers(a.spec), ...moneyMarkers(b.spec), ...a.season!.staffOnly, ...b.season!.staffOnly];

  it("renders every page under src/app/sign-in, found on disk", () => {
    const covered = new Set([...PUBLIC.map((p) => p.file), EMAIL_LINK_PAGE, STOP_EMAILS_PAGE, ...REGISTER_PAGES, ...LINK_PAGES.map(([folder]) => `src/app/sign-in/${folder}/[token]/page.tsx`)]);
    const missing = filesUnder("src/app/sign-in").filter((f) => /\/page\.tsx$/.test(f) && !covered.has(f));
    expect(missing, "A page a visitor reaches before signing in is rendered here with no session: add it to PUBLIC (or, for a link's page, LINK_PAGES).").toEqual([]);
  });

  it.each(PUBLIC)("$file shows a visitor with no session none of either family's data", async ({ file, props, shows }) => {
    const outcome = await pageOutcome(await load(file), props);
    if (!("html" in outcome)) expect.fail(`${file} did not render for a visitor with no session: ${JSON.stringify(outcome)}`);
    if (shows) expect(outcome.html, `${file}: rendered in its ready state`).toContain(shows);
    const text = outcome.html.toLowerCase();
    expect(markers().filter((m) => text.includes(m.toLowerCase()))).toEqual([]);
  });

  // The public shop (docs/superpowers/specs/2026-12-22-public-shop-design.md): every page under src/app/shop, closed and open.
  it("the public shop shows a visitor with no session none of either family's data, closed or open", async () => {
    const pages = filesUnder("src/app/shop").filter((f) => /\/page\.tsx$/.test(f)).sort();
    expect(pages).toEqual(["src/app/shop/[itemId]/page.tsx", "src/app/shop/bag/page.tsx", "src/app/shop/order/[link]/page.tsx", "src/app/shop/page.tsx"]);
    const kept = await db.select().from(setting);
    try {
      await storeIsAt("stripe");
      const { itemId } = await seedStoreItem({ name: "Shop pennant", source: "stripe", options: [{ name: "One size", priceCents: 700 }] });
      await db.update(storeItem).set({ publicShop: true }).where(eq(storeItem.id, itemId));
      // A buyer's order, opened by its own link, whether or not the shop is.
      const [order] = await db.insert(storeOrder).values({ familyId: null, placedBy: null, source: "stripe", state: "waiting", totalCents: 700, payPlugin: "stripe" }).returning({ id: storeOrder.id });
      await db.insert(storeBuyer).values({ orderId: order!.id, name: "A Buyer", email: a.identity.email, pressId: crypto.randomUUID() });
      const link = shopOrderPath(order!.id).split("/").pop()!;
      for (const open of [false, true]) {
        await openPublicShop({ open });
        for (const file of [...pages, "src/app/shop/not-found.tsx"]) {
          const outcome = await pageOutcome(await load(file), { params: { itemId, link } });
          if (!("html" in outcome)) expect.fail(`${file} did not render for a visitor with no session: ${JSON.stringify(outcome)}`);
          if (!/not-found|\/bag\/|\/order\//.test(file)) expect(outcome.html.includes("Shop pennant"), `${file}: the item is drawn only while the shop is open`).toBe(open);
          const text = outcome.html.toLowerCase();
          expect(markers().filter((m) => text.includes(m.toLowerCase()))).toEqual([]);
        }
      }
    } finally { await db.delete(setting); await db.insert(setting).values(kept); }
  });

  // The set-up and reset pages (slice SI-2) are public too: with a token that names no link (the refusal), and with a
  // live link of family A's own parent (the form), they show none of either family's data, A's included.
  it.each(LINK_PAGES)("the %s link's page shows a visitor with no session none of either family's data", async (folder, purpose) => {
    const Page = await load(`src/app/sign-in/${folder}/[token]/page.tsx`);
    const live = await mintLink(a.identity.parentId, purpose);
    for (const [token, form] of [[unknownToken(), false], [live, true]] as const) {
      const outcome = await pageOutcome(Page, { params: { token } });
      if (!("html" in outcome)) expect.fail(`${folder} did not render for a visitor with no session: ${JSON.stringify(outcome)}`);
      expect(outcome.html.includes('type="password"'), `${folder}: the form is shown only for a live link`).toBe(form);
      const text = outcome.html.toLowerCase();
      expect(markers().filter((m) => text.includes(m.toLowerCase()))).toEqual([]);
    }
  });

  // With Google and Microsoft on for parents (issue #443) a live set-up link's page offers them, and says how a trip to one ended.
  it("the set-up link's page with Google and Microsoft on shows none of either family's data, however a trip to one ended", async () => {
    const Page = await load("src/app/sign-in/set-up/[token]/page.tsx");
    const live = await mintLink(a.identity.parentId, "setup"), kept = await db.select().from(setting);
    await providersOn("google", "microsoft");
    try {
      for (const account of [undefined, "refused", "cancelled", "busy"]) for (const [token, form] of [[unknownToken(), false], [live, true]] as const) {
        const outcome = await pageOutcome(Page, { params: { token }, searchParams: account ? { account } : {} });
        if (!("html" in outcome)) expect.fail(`the page did not render for a visitor with no session: ${JSON.stringify(outcome)}`);
        expect(outcome.html.includes("Continue with"), "the buttons are shown only for a live link").toBe(form);
        const text = outcome.html.toLowerCase();
        expect(markers().filter((m) => text.includes(m.toLowerCase()))).toEqual([]);
      }
    } finally { await db.delete(authProvider); await db.delete(setting); await db.insert(setting).values(kept); }
  });

  it("a new sign-in email's link shows a visitor with no session none of either family's data, refused or live", async () => {
    const Page = await load(EMAIL_LINK_PAGE);
    const live = unknownToken();
    await db.delete(parentEmailChange).where(eq(parentEmailChange.parentId, a.identity.parentId));
    await db.insert(parentEmailChange).values({ parentId: a.identity.parentId, askedByStaff: "00000000-0000-4000-8000-000000000001", newEmail: "ansgar.moved@family-a-moving.example",
      tokenHash: hashEmailLinkToken(live), expiresAt: new Date(Date.now() + 3_600_000) });
    for (const [token, form] of [[unknownToken(), false], [live, true]] as const) {
      const outcome = await pageOutcome(Page, { params: { token } });
      if (!("html" in outcome)) expect.fail(`the page did not render for a visitor with no session: ${JSON.stringify(outcome)}`);
      expect(outcome.html.includes("<form"), "the question is asked only for a live link").toBe(form);
      const text = outcome.html.toLowerCase();
      expect([...markers(), "ansgar.moved"].filter((m) => text.includes(m.toLowerCase()))).toEqual([]);
    }
  });

  it("the link that stops club message emails shows a visitor with no session none of either family's data, refused or live", async () => {
    const Page = await load(STOP_EMAILS_PAGE);
    for (const [token, form] of [[unknownToken(), false], [stopEmailsLink(a.identity.parentId).split("/").at(-1)!, true]] as const) {
      const outcome = await pageOutcome(Page, { params: { token } });
      if (!("html" in outcome)) expect.fail(`the page did not render for a visitor with no session: ${JSON.stringify(outcome)}`);
      expect(outcome.html.includes("<form"), "the question is asked only for a live link").toBe(form);
      const text = outcome.html.toLowerCase();
      expect(markers().filter((m) => text.includes(m.toLowerCase()))).toEqual([]);
    }
  });

  // The mailed page shows the one address its own link was mailed to: here family A's own guardian's, typed by a stranger.
  it("a new family's registration pages show a visitor with no session none of either family's data, refused or live", async () => {
    const [Club, Mailed] = await Promise.all(REGISTER_PAGES.map(load));
    const op = { actor: { door: "system" as const, id: null, label: "test" }, ip: null };
    await seedParentSettings({ signin: true, welcome: true });
    expect(await turnRegistrationOn(await clubToday(), op)).toEqual({ ok: true });
    const on = await registrationShown(), mailed = unknownToken(), typed = a.spec.parent.email;
    await db.insert(registrationAsk).values({ email: typed, tokenHash: hashAskToken(mailed), expiresAt: new Date(Date.now() + 3_600_000) });
    try {
      for (const [Page, token, form] of [[Club, unknownToken(), false], [Club, on.on ? on.address!.split("/").at(-1)! : "", true], [Mailed, unknownToken(), false], [Mailed, mailed, true]] as const) {
        const outcome = await pageOutcome(Page!, { params: { token } });
        if (!("html" in outcome)) expect.fail(`the page did not render for a visitor with no session: ${JSON.stringify(outcome)}`);
        expect(outcome.html.includes("<form"), "the form is shown only for a live link").toBe(form);
        const text = (token === mailed ? outcome.html.replaceAll(typed, "") : outcome.html).toLowerCase();
        expect(markers().filter((m) => text.includes(m.toLowerCase()))).toEqual([]);
      }
    } finally { await turnRegistrationOff(op); await seedParentSettings({ welcome: false }); }
  });

  // Every page under src/app/staff/sign-in but the sign-in page itself (PUBLIC, above): a link's, or Reset my password.
  it("a staff link's page, and Reset my password, show a visitor with no session none of either family's data and names nobody, refused or live", async () => {
    const pages = filesUnder("src/app/staff/sign-in").filter((f) => /\/page\.tsx$/.test(f) && !PUBLIC.some((p) => p.file === f));
    expect(pages.sort()).toEqual(["password", "reset/[token]", "set-up/[token]"].map((p) => `src/app/staff/sign-in/${p}/page.tsx`));
    const [Ask, Reset, Page] = [await load(pages[0]!), await load(pages[1]!), await load(pages[2]!)];
    const pat = await seedStaff({ email: "pat.new@example.org", name: "Pat Newcomer", status: "invited" }), live = unknownToken();
    const una = await seedStaff({ email: "una.old@example.org", name: "Una Forgetful" });
    await seedStaffPassword(una.id);
    const reset = await seedStaffLink(una.id, { purpose: "reset" });
    await db.insert(setting).values({ key: PORTAL_SIGNIN_SETTING, value: { on: true } });
    await db.insert(staffSigninToken).values({ purpose: "setup", staffUserId: pat.id, tokenHash: hashStaffLink(live), expiresAt: new Date(Date.now() + 3_600_000) });
    try {
      for (const [token, form] of [[unknownToken(), false], [live, true]] as const) {
        const outcome = await pageOutcome(Page, { params: { token } });
        if (!("html" in outcome)) expect.fail(`the page did not render for a visitor with no session: ${JSON.stringify(outcome)}`);
        expect(outcome.html.includes(STAFF_SIGNIN_COPY.addPasskey), "a passkey is offered only for a live link").toBe(form);
        expect(outcome.html.includes(STAFF_SIGNIN_COPY.usePassword), "a password is offered only for a live link").toBe(form);
        const text = outcome.html.toLowerCase();
        expect([...markers(), "pat.new", "newcomer"].filter((m) => text.includes(m.toLowerCase()))).toEqual([]);
      }
      for (const [P, token, form] of [[Reset, unknownToken(), false], [Reset, live, false], [Reset, reset, true], [Page, reset, false], [Ask, "", true]] as const) {
        const outcome = await pageOutcome(P, token ? { params: { token } } : undefined);
        if (!("html" in outcome)) expect.fail(`the page did not render for a visitor with no session: ${JSON.stringify(outcome)}`);
        expect(outcome.html.includes("<form"), "a form only for a live link of the page's own kind").toBe(form);
        const text = outcome.html.toLowerCase();
        expect([...markers(), "pat.new", "newcomer", "una.old", "forgetful"].filter((m) => text.includes(m.toLowerCase()))).toEqual([]);
      }
    } finally { await db.delete(setting).where(eq(setting.key, PORTAL_SIGNIN_SETTING)); }
  });

  it("the family chooser sends a visitor with no session to sign in, showing nothing", async () => {
    expect(await pageOutcome(await load("src/app/choose-family/page.tsx"))).toMatchObject({ redirect: expect.stringMatching(/^\/sign-in/) });
  });

  it("the offline page is the same file for everyone, with no family data", () => {
    const html = readFileSync(path.join(root, "public/offline.html"), "utf8").toLowerCase();
    expect(markers().filter((m) => html.includes(m.toLowerCase()))).toEqual([]);
  });
});
