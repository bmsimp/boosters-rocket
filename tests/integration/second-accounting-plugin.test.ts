import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asParent, asStaff, pageOutcome, renderPage, type Page } from "../helpers/signed-in";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { accountingLink, auditLog, family, setting, student, writeQueue } from "@/lib/db/schema";
import { INSTALLED, familiesByHand, recordLinks, recordSends, permissionsHiddenWhileOff } from "@/plugins";
import { LAST_ACCOUNTING_KEY, PLUGINS_ON_KEY, type Plugin } from "@/plugins/types";
import { DETAILS_WHOSE_KEY, loadMyFamily, whoseDetailsNow } from "@/lib/parents/my-family";
import { currentRosterTag, ROSTER_MOVED, rosterMovedWords } from "@/lib/seasons/roster-lock";
import { turnOffAccounting } from "@/lib/settings/turn-off";
import { turnOnAccounting } from "@/lib/settings/turn-on";
import { SHAPE_KEY } from "@/plugins/quickbooks/books/shape";
import { createAction, moveAction, renameHereAction } from "@/app/staff/(app)/roster/write-actions";
import { renamePersonAction, savePersonDetailsAction } from "@/app/staff/(app)/parents/actions";
import RosterPage from "@/app/staff/(app)/roster/page";
import ImportPage from "@/app/staff/(app)/roster/import/page";
import ParentsPage from "@/app/staff/(app)/parents/page";
import PersonPage from "@/app/staff/(app)/parents/[id]/page";
import BalancesPage from "@/app/staff/(app)/balances/page";
import LinksPage from "@/app/staff/(app)/links/page";
import MoneyHub from "@/app/staff/(app)/money/page";
import ReconciliationPage from "@/app/staff/(app)/reconciliation/page";
import PaymentsPage from "@/app/(parent)/payments/page";
import IntegrationsPage from "@/app/staff/(app)/settings/integrations/page";
import { turnOnAccountingAction } from "@/app/staff/(app)/settings/integrations/actions";
import { booksOffered, parseBooksForm } from "@/lib/setup/books";
import { accountingOff, resetDb, seedStaff } from "../helpers/db";
import { seedTwoFamilies, type SeededParent } from "../helpers/parent";
import { recordOfCustomer } from "../helpers/app-records";
import { installTestBooks, removeTestBooks, testBooks } from "../helpers/test-books";

// The core with a second accounting plugin (issue #355; docs/superpowers/specs/2026-12-22-xero-plugin-design.md, sections
// 5 and 8): one that only reads its books, in a club that had QuickBooks. Families are kept by hand, the shared pages are
// its own, and nothing is answered from QuickBooks' links, which are kept for when QuickBooks is on again.

let a: SeededParent, b: SeededParent;
let familyA: Awaited<ReturnType<typeof recordOfCustomer>>;
let admin: Awaited<ReturnType<typeof seedStaff>>;

beforeAll(installTestBooks);
afterAll(removeTestBooks);
beforeEach(async () => {
  await resetDb();
  ({ a, b } = await seedTwoFamilies());
  familyA = await recordOfCustomer(a.spec.family.qboId, "family");
  admin = await seedStaff({ email: "admin@club.org", name: "Ada Admin", admin: true });
  asStaff(admin);
});

const put = (key: string, value: unknown) => db.insert(setting).values({ key, value }).onConflictDoUpdate({ target: setting.key, set: { value } });
const stored = async (key: string) => (await db.select().from(setting).where(eq(setting.key, key)))[0]?.value;
const op = () => ({ actor: { door: "staff" as const, id: admin.id, label: admin.email }, ip: null });
/** QuickBooks off and the test plugin on, as a club that moved: its links and figures kept. */
const moveToTestBooks = async () => {
  await accountingOff();
  expect(await turnOnAccounting("test-books", op())).toEqual({ ok: true });
};

describe("the links the core reads", () => {
  it("are QuickBooks' while it is on, and nobody's while books that keep none are on, though the rows stay", async () => {
    const links = await db.select().from(accountingLink);
    expect(links.length).toBeGreaterThan(0);
    expect(await recordLinks().customerOfFamily(familyA as never)).toBe(a.spec.family.qboId);
    const shape = await recordLinks().shape();
    expect(shape).not.toBeNull();
    await moveToTestBooks();
    expect(await recordLinks().customerOfFamily(familyA as never)).toBeNull();
    expect(await recordLinks().familyLinkState(familyA as never)).toEqual({ state: "none" });
    expect(await recordLinks().rosterSource()).toBeNull();
    expect(await recordLinks().shape()).toBeNull();
    expect((await recordLinks().linksOf({ families: [familyA as never], students: [] })).customerOfFamily.size).toBe(0);
    expect(await currentRosterTag()).toBe("none");
    expect(await recordSends().guardianMaySend([{ guardianId: a.identity.parentId, familyId: familyA as never }])).toBe(false);
    expect(await db.transaction((tx) => recordLinks().customerOfFamily(familyA as never, tx))).toBeNull();
    expect(await db.select().from(accountingLink)).toEqual(links);
  });

  it("stay QuickBooks' once an Admin turns it off, which records it as the last one on", async () => {
    await db.delete(writeQueue);
    // Another accounting plugin first in the list: what was stored answers, not the first installed.
    const list = INSTALLED as Plugin[];
    const at = list.indexOf(testBooks);
    list.unshift(...list.splice(at, 1));
    try {
      expect(await turnOffAccounting("quickbooks", { payments: "none", acknowledged: true, drawnFor: "none" }, op())).toMatchObject({ ok: true });
      expect(await stored(LAST_ACCOUNTING_KEY)).toBe("quickbooks");
      expect(await recordLinks().customerOfFamily(familyA as never)).toBe(a.spec.family.qboId);
    } finally { list.push(list.shift()!); }
  });

  it("with no books on are the last one's that was, and QuickBooks' for a club that turned it off before that was kept", async () => {
    await accountingOff();
    // Turned off by an earlier release: nothing stored says which was on.
    expect(await stored(LAST_ACCOUNTING_KEY)).toBeUndefined();
    expect(await recordLinks().customerOfFamily(familyA as never)).toBe(a.spec.family.qboId);
    await moveToTestBooks();
    const off = await turnOffAccounting("test-books", { payments: "none", acknowledged: false, drawnFor: "none" }, { actor: { door: "staff", id: admin.id, label: admin.email }, ip: null });
    expect(off).toMatchObject({ ok: true, name: "Test Books Online" });
    expect(await stored(LAST_ACCOUNTING_KEY)).toBe("test-books");
    expect(await recordLinks().customerOfFamily(familyA as never)).toBeNull();
    expect(await turnOnAccounting("quickbooks", op())).toEqual({ ok: true });
    expect(await recordLinks().customerOfFamily(familyA as never)).toBe(a.spec.family.qboId);
    // One this release doesn't have answers nothing, never another's.
    await accountingOff();
    await put(LAST_ACCOUNTING_KEY, "gone-books");
    expect(await recordLinks().customerOfFamily(familyA as never)).toBeNull();
  });
});

describe("families, with books that are only read", () => {
  it("are added, renamed and moved by hand, sending nothing", async () => {
    expect(await familiesByHand()).toBe(false);
    await moveToTestBooks();
    expect(await familiesByHand()).toBe(true);
    const tag = await currentRosterTag();
    expect(await createAction(tag, "family", "Willow Household")).toMatchObject({ ok: true });
    const [made] = await db.select().from(family).where(eq(family.name, "Willow Household"));
    expect(made?.active).toBe(true);
    expect(await renameHereAction(tag, "family", String(made!.id), "Willow Family")).toMatchObject({ ok: true });
    const [moved] = await db.select().from(student).where(eq(student.familyId, familyA as never));
    expect(await moveAction(tag, String(moved!.id), String(made!.id))).toMatchObject({ ok: true });
    expect((await db.select().from(student).where(eq(student.id, moved!.id)))[0]!.familyId).toBe(made!.id);
    expect(await db.select().from(writeQueue)).toEqual([]);
    const list = await renderPage(RosterPage as Page);
    expect(list).toContain("Willow Family");
    expect(list).not.toContain("QuickBooks");
    expect("html" in (await pageOutcome(ImportPage as Page))).toBe(true);
  });

  it("with QuickBooks on have no spreadsheet import, as before", async () => {
    expect(await pageOutcome(ImportPage as Page)).toEqual({ notFound: true });
  });
});

describe("contact details", () => {
  it("stay the family's after a club whose books had no parents moves to books with no shape, and the person's otherwise", async () => {
    expect(await whoseDetailsNow()).toBe("person");
    await moveToTestBooks();
    expect(await stored(DETAILS_WHOSE_KEY)).toBe("person");
    expect(await whoseDetailsNow()).toBe("person");

    await accountingOff();
    await put(SHAPE_KEY, { kind: "flat", memberTypeIds: ["1"] });
    await db.delete(setting).where(eq(setting.key, LAST_ACCOUNTING_KEY));
    await db.update(family).set({ phone: "555-0177" }).where(eq(family.id, familyA as never));
    await moveToTestBooks();
    expect(await whoseDetailsNow()).toBe("family");
    const mine = await loadMyFamily({ parentId: a.identity.parentId, familyId: familyA as never, email: a.identity.email, name: a.identity.name } as never);
    expect(mine?.me).toMatchObject({ phone: "555-0177", edits: "family" });
    // Staff aren't sent to a family page that has no such card, and a save drawn for the person's is refused.
    const person = await renderPage(PersonPage as Page, { params: { id: a.identity.parentId } });
    expect(person).toContain("They can change it on their Family page.");
    expect(person).not.toContain("Change them on the family");
    expect(await savePersonDetailsAction(a.identity.parentId, { phone: "", line1: "", line2: "", city: "", region: "", postalCode: "", country: "", version: "p:0" })).toMatchObject({ ok: false });
  });
});

describe("the pages accounting plugins share", () => {
  it("are drawn by the one that is on, for its own guard, and Not found where it names none", async () => {
    await moveToTestBooks();
    expect(await renderPage(BalancesPage as Page)).toContain("Balances from Test Books for admin@club.org");
    expect(await renderPage(MoneyHub as Page)).toContain("Balances");
    expect(await pageOutcome(LinksPage as Page)).toEqual({ notFound: true });
    expect(await pageOutcome(ReconciliationPage as Page)).toEqual({ notFound: true });
    asStaff(await seedStaff({ email: "helper@club.org", name: "Hal Helper" }));
    expect(await pageOutcome(BalancesPage as Page)).toEqual({ redirect: "/refused" });
    // The parent's, for the session's family alone.
    asParent(a.identity);
    const html = await renderPage(PaymentsPage as Page);
    expect(html).toContain(`Payments from Test Books for ${String(familyA)}`);
    expect(html).not.toContain(String(await recordOfCustomer(b.spec.family.qboId, "family")));
  });

  it("are Not found with no books on", async () => {
    await accountingOff();
    for (const page of [BalancesPage, LinksPage]) expect(await pageOutcome(page as Page)).toEqual({ notFound: true });
    // The Money hub is the core's: it stays for the pages of its group that need no books, such as Fundraising.
    const hub = await renderPage(MoneyHub as Page);
    expect(hub).toContain('href="/staff/fundraising"');
    expect(hub).not.toMatch(/href="\/staff\/(balances|links)"/);
    asParent(a.identity);
    expect(await pageOutcome(PaymentsPage as Page)).toEqual({ notFound: true });
  });

  it("keep their shared permissions on the roles checklist while either plugin is on", async () => {
    await moveToTestBooks();
    const hidden = await permissionsHiddenWhileOff();
    expect(hidden.has("Settings.QuickBooks.ReadWrite")).toBe(true);
    expect(hidden.has("Finance.Balance.Read")).toBe(false);
    expect(hidden.has("Accounting.Link.ReadWrite")).toBe(false);
    await accountingOff();
    expect((await permissionsHiddenWhileOff()).has("Finance.Balance.Read")).toBe(true);
  });
});

describe("choosing an accounting system", () => {
  it("offers each installed one in its own words, in setup and on Integrations, and turns on the one pressed", async () => {
    expect(booksOffered()).toEqual([
      { value: "quickbooks", label: "QuickBooks Online", hint: "Families see what they owe and pay online. The first Admin connects it after setup." },
      { value: "test-books", label: "Test Books Online", hint: "Test Books' own setup words." },
    ]);
    expect(parseBooksForm("test-books", undefined)).toEqual({ books: "test-books" });
    expect(parseBooksForm("gone-books", undefined)).toBeNull();
    expect(parseBooksForm("square", undefined)).toBeNull();
    await accountingOff();
    const html = await renderPage(IntegrationsPage as Page);
    expect(html).toContain("/integrations/quickbooks/qb-ball.svg");
    expect(html).toContain("Shows each family its invoices with a Pay button. You connect it next.");
    expect(html).toMatch(/data-turn-on="test-books"[\s\S]*Test Books(&#x27;|') own turn-on words\./);
    expect(await turnOnAccountingAction("test-books")).toEqual({ ok: true, message: "Test Books Online is on. Connect it next.", next: "/staff/settings/test-books/setup" });
    expect(await stored(PLUGINS_ON_KEY)).toEqual(["test-books"]);
    expect(await turnOnAccountingAction("square")).toMatchObject({ ok: false });
  });
});

describe("the words", () => {
  const person = () => renderPage(PersonPage as Page, { params: { id: a.identity.parentId } });

  it("name the books that are on, and speak of sending only for books the portal writes to", async () => {
    expect(await renderPage(ParentsPage as Page)).toContain("A change in QuickBooks never gives or ends a sign-in.");
    const before = await person();
    expect(before).toContain("In QuickBooks");
    expect(before).toContain("sent to their Parent customer in each family");
    expect(await rosterMovedWords()).toBe(ROSTER_MOVED);

    await moveToTestBooks();
    expect(await renderPage(ParentsPage as Page)).toContain("A change in Test Books never gives or ends a sign-in.");
    const after = await person();
    expect(after).not.toContain("QuickBooks");
    expect(after).not.toContain("In Test Books");
    expect(after).not.toContain("sent to their Parent");
    expect(after).not.toContain("Reconciliation");
    expect(await rosterMovedWords()).toBe("The roster has been read from another Test Books company since this page was opened, so nothing was changed. Reload the page.");

    await accountingOff();
    expect(await renderPage(ParentsPage as Page)).not.toContain("never gives or ends a sign-in");
    expect(await person()).not.toContain("QuickBooks");
    expect(await db.select().from(auditLog).where(eq(auditLog.action, "parent.read"))).toHaveLength(3);
  });

  it("of a refusal while someone else changes the person speak of sending only for books the portal writes to", async () => {
    const held = [vi.spyOn(recordSends(), "guardianMaySend").mockResolvedValue(true), vi.spyOn(recordSends(), "whileGuardiansHeld").mockResolvedValue(null)];
    try {
      const refused = async () => { const r = await renamePersonAction(a.identity.parentId, "Another Name"); return r.ok ? [] : r.errors; };
      expect(await refused()).toEqual(["This person is being changed at this moment (by someone else here, or a change to one of their Parent customers on its way to QuickBooks), so their name wasn't changed. Try again in a minute."]);
      await accountingOff();
      expect(await refused()).toEqual(["This person is being changed by someone else just now, so their name wasn't changed. Try again in a minute."]);
    } finally { held.forEach((h) => h.mockRestore()); }
  });
});
