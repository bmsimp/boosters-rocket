import { describe, it, expect, vi, beforeEach } from "vitest";

const state = vi.hoisted(() => ({ setup: true }));
vi.mock("@/lib/setup/session", () => ({ hasSetupSession: async () => state.setup, startSetupSession: async () => {}, SETUP_COOKIE: "br_setup" }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "cf-connecting-ip": "203.0.113.41" }), cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => { throw Object.assign(new Error("NEXT_REDIRECT"), { url }); },
  notFound: () => { throw Object.assign(new Error("NEXT_NOT_FOUND"), { notFound: true }); },
  useRouter: () => ({ refresh: () => undefined, push: () => undefined }),
  usePathname: () => "/setup",
  useSearchParams: () => new URLSearchParams(),
}));

import { eq } from "drizzle-orm";
import { prerender } from "react-dom/static";
import SetupPage from "@/app/setup/page";
import { goToStepAction, saveSetupBooksAction } from "@/app/setup/actions";
import { getSetupState, updateSetupState } from "@/lib/setup/state";
import { saveClubSettings } from "@/lib/settings/club";
import { PAYMENTS_SETTING, paymentsByHand } from "@/lib/settings/payments";
import { ADDRESS_FOR_GOOD } from "@/lib/health/address";
import { accountingOn } from "@/plugins";
import { PLUGINS_ON_KEY } from "@/plugins/types";
import { db } from "@/lib/db/client";
import { auditLog, qboConnection, setting } from "@/lib/db/schema";
import { resetDb, seedProvider, seedStaff, seedWorkingMail } from "../helpers/db";

// Stage 5's slice P8: setup's "Your books" step (docs/superpowers/specs/2026-11-28-accounting-plugin-design.md,
// section 2, and mock screen 1), between Outgoing mail and First Admin, on a new installation only.

const form = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
const redirectOf = async (p: Promise<unknown>) => ((await p.catch((e: { url?: string }) => e)) as { url?: string } | undefined)?.url;
async function page(step?: string, error?: string): Promise<string> {
  const { prelude } = await prerender(await SetupPage({ searchParams: Promise.resolve({ ...(step ? { step } : {}), ...(error ? { error } : {}) }) }));
  return (await new Response(prelude).text()).replaceAll("<!-- -->", "");
}
const textOf = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replaceAll("&#x27;", "'");
const progress = (html: string) => [.../<ol class="setup-progress">(.*?)<\/ol>/.exec(html)![1]!.matchAll(/<li[^>]*>([^<]*)<\/li>/g)].map((m) => m[1]);
const storedOn = async () => (await db.select().from(setting).where(eq(setting.key, PLUGINS_ON_KEY)))[0]?.value;
const audits = async () => db.select().from(auditLog).where(eq(auditLog.action, "setup.books.save"));

describe("setup's Your books step", () => {
  beforeEach(async () => {
    await resetDb();
    state.setup = true;
    // A new installation: nothing stored for plugins (resetDb gives the test club QuickBooks on), the club named, staff
    // sign-in saved and mail working.
    await db.delete(setting).where(eq(setting.key, PLUGINS_ON_KEY));
    await saveClubSettings({ name: "Lakeside Band", shortName: "LB", color: "#225588", treasurerEmail: "", timeZone: "UTC" }, { door: "system", id: null, label: "setup" }, null);
    await seedProvider("staff-google", { clientId: "x.apps.googleusercontent.com" });
    await seedWorkingMail();
  });

  it("says at every step, and before the setup code is entered, that changing the portal's address stops its passkeys", async () => {
    expect(ADDRESS_FOR_GOOD).toBe("Choose it for good: passkeys work only at this address, so changing it stops every one already made.");
    state.setup = false;
    const locked = await page();
    expect(locked).toContain("Enter the setup code");
    expect(textOf(locked)).toContain(ADDRESS_FOR_GOOD);
    state.setup = true;
    for (const [i, step] of ["club", "staff", "mail", "books", "admin"].entries()) {
      if (step === "admin") await updateSetupState({ books: "none" });
      const html = await page(step);
      expect(html, step).toMatch(new RegExp(`<li aria-current="step">${i + 1}\\. `));
      expect(textOf(html), step).toContain(ADDRESS_FOR_GOOD);
    }
  });

  it("comes after Outgoing mail and before First Admin, with No accounting system chosen and the payments choice under it", async () => {
    const mail = await page("mail");
    expect(mail).toMatch(/<button class="btn">Next: your books<\/button>/);
    expect(await redirectOf(goToStepAction("books"))).toBe("/setup?step=books");
    const html = await page("books");
    expect(progress(html)).toEqual(["1. Your club", "2. Staff sign-in", "3. Outgoing mail", "4. Your books", "5. First Admin"]);
    expect(html).toContain('<li aria-current="step">4. Your books</li>');
    const text = textOf(html);
    for (const words of [
      "Step 4: Your books",
      "If the club keeps its books in an accounting system, families can see what they owe and pay from the portal. You can change this later under Settings.",
      "Where the club keeps its books",
      "QuickBooks Online Families see what they owe and pay online. The first Admin connects it after setup.",
      "No accounting system, or one we don't connect to yet The club has no accounting system, or uses one Boosters Rocket doesn't connect to yet. Families, students, forms and volunteering work on their own.",
      "Payments How the club keeps track of what families pay, when no accounting system is connected.",
      "Track payments by hand Staff mark a family paid, with the amount and date. Parents see paid or owed.",
      "Don't track payments Payment requirements are hidden from parents and don't count toward a step.",
      "Next: first Admin", "Back to outgoing mail",
    ]) expect(text).toContain(words);
    // The legend is read out but not drawn: the heading above says it.
    expect(html).toContain('<legend class="visually-hidden">Accounting system</legend>');
    expect(html).toMatch(/<input type="radio" name="books" checked="" value="none"\/>/);
    expect(html).toMatch(/<input type="radio" name="payments" checked="" value="byHand"\/>/);
  });

  it("won't show the first Admin until the books are chosen, by the button, the address or the finish", async () => {
    expect(await redirectOf(goToStepAction("admin"))).toBe("/setup?step=books&error=books_first");
    expect(await redirectOf(page("admin"))).toBe("/setup?step=books&error=books_first");
    expect(textOf(await page("books", "books_first"))).toContain("Choose where the club keeps its books first.");
  });

  it("holds the first Admin's save and the finish until the books are chosen, though the Admin is made at sign-in", async () => {
    const { saveFirstAdminAction } = await import("@/app/setup/actions");
    const { booksStepOwed } = await import("@/lib/setup/books");
    const fd = new FormData(); fd.set("name", "Ana Rivera"); fd.set("email", "ana@club.org");
    expect(await saveFirstAdminAction(null, fd)).toEqual({ error: "Choose where the club keeps its books first." });
    // An Admin already made (a state saved before this step existed, at step admin): the books are still owed.
    await updateSetupState({ step: "admin", adminEmail: "ana@club.org", adminName: "Ana Rivera" });
    await seedStaff({ email: "ana@club.org", name: "Ana Rivera", admin: true });
    expect(await booksStepOwed()).toBe(true);
    expect(await redirectOf(page("admin"))).toBe("/setup?step=books&error=books_first");
    // Whose installation has Admins but nothing stored is shown QuickBooks, as every such club is.
    expect(await page("books")).toMatch(/name="books" checked="" value="quickbooks"/);
    await saveSetupBooksAction(form({ books: "quickbooks" })).catch(() => undefined);
    expect(await booksStepOwed()).toBe(false);
    expect(await storedOn()).toEqual(["quickbooks"]);
    // Once chosen it stays a step of this setup, so it can be changed.
    expect(progress(await page("books"))).toEqual(["1. Staff sign-in", "2. Outgoing mail", "3. Your books", "4. First Admin"]);
  });

  it("with No accounting system, records none on and the payments choice, audited, and goes on to the first Admin", async () => {
    expect(await redirectOf(saveSetupBooksAction(form({ books: "none", payments: "none" })))).toBe("/setup?step=admin");
    expect(await storedOn()).toEqual([]);
    expect(await accountingOn()).toBeNull();
    expect(await paymentsByHand()).toBe(false);
    expect(await getSetupState()).toMatchObject({ books: "none", step: "admin" });
    expect(await audits()).toMatchObject([{ door: "system", actorLabel: "setup", ip: "203.0.113.41", before: { books: null },
      after: { books: "none", pluginsOn: [], paymentsByHand: false } }]);
    expect(textOf(await page("admin"))).toContain("Step 5: First Admin");
    expect(textOf(await page("admin"))).toContain("Back to your books");
    // Back on the step, what was chosen is chosen.
    const html = await page("books");
    expect(html).toMatch(/name="books" checked="" value="none"/);
    expect(html).toMatch(/name="payments" checked="" value="none"/);
  });

  it("with QuickBooks Online, records it on, leaves the payments choice as it is, and connects nothing", async () => {
    expect(await redirectOf(saveSetupBooksAction(form({ books: "quickbooks", payments: "none" })))).toBe("/setup?step=admin");
    expect(await storedOn()).toEqual(["quickbooks"]);
    expect((await accountingOn())?.key).toBe("quickbooks");
    expect((await db.select().from(setting).where(eq(setting.key, PAYMENTS_SETTING)))).toEqual([]);
    expect(await audits()).toMatchObject([{ after: { books: "quickbooks", pluginsOn: ["quickbooks"] } }]);
    expect((await audits())[0]!.after).not.toHaveProperty("paymentsByHand");
    expect(await db.select().from(qboConnection)).toEqual([]);
    const html = await page("books");
    expect(html).toMatch(/name="books" checked="" value="quickbooks"/);
    // With QuickBooks chosen the payments question isn't asked.
    expect(html).not.toContain('name="payments"');
    // Chosen again, the answer is replaced.
    await saveSetupBooksAction(form({ books: "none", payments: "byHand" })).catch(() => undefined);
    expect(await storedOn()).toEqual([]);
    expect(await paymentsByHand()).toBe(true);
    expect((await audits()).map((a) => a.before)).toEqual(expect.arrayContaining([{ books: "quickbooks" }]));
  });

  it("leaves a plugin of another kind on when the answer is given again", async () => {
    await saveSetupBooksAction(form({ books: "quickbooks", payments: "none" })).catch(() => undefined);
    await db.update(setting).set({ value: ["quickbooks", "documenso"] }).where(eq(setting.key, "plugins.on"));
    await saveSetupBooksAction(form({ books: "none", payments: "none" })).catch(() => undefined);
    expect(await storedOn()).toEqual(["documenso"]);
  });

  it("refuses anything but the page's words, and saves nothing", async () => {
    for (const f of [{ books: "xero" }, { books: "none" }, { books: "none", payments: "maybe" }, {}] as Record<string, string>[]) {
      expect(await redirectOf(saveSetupBooksAction(form(f)))).toBe("/setup?step=books&error=books_choice");
    }
    expect(await storedOn()).toBeUndefined();
    expect(await audits()).toEqual([]);
    expect(textOf(await page("books", "books_choice"))).toContain("That didn't go through. Choose again, then press Next.");
  });

  it("waits for mail to work, and needs a setup session", async () => {
    await db.delete(setting).where(eq(setting.key, "mail.status"));
    expect(await redirectOf(goToStepAction("books"))).toBe("/setup?step=mail&error=mail_first");
    expect(await redirectOf(page("books"))).toBe("/setup?step=mail&error=mail_first");
    expect(await redirectOf(saveSetupBooksAction(form({ books: "none", payments: "byHand" })))).toBe("/setup?step=mail&error=mail_first");
    await db.delete(setting).where(eq(setting.key, "mail"));
    await seedWorkingMail();
    state.setup = false;
    await expect(saveSetupBooksAction(form({ books: "none", payments: "byHand" }))).rejects.toThrow();
    expect(await storedOn()).toBeUndefined();
  });

  it("isn't asked again on an existing installation: a reopened setup goes from mail to the first Admin, and keeps its books", async () => {
    await db.insert(setting).values({ key: PLUGINS_ON_KEY, value: ["quickbooks"] });
    await seedStaff({ email: "admin@club.org", name: "Ada Admin", admin: true });
    await updateSetupState({ status: "open", step: "mail" });
    const html = await page("books");
    expect(progress(html)).toEqual(["1. Staff sign-in", "2. Outgoing mail", "3. First Admin"]);
    expect(html).not.toContain("Your books");
    expect(await page("mail")).toMatch(/<button class="btn">Next: first Admin<\/button>/);
    expect(await redirectOf(goToStepAction("books"))).toBe("/setup?step=admin");
    expect(await redirectOf(goToStepAction("admin"))).toBe("/setup?step=admin");
    expect(textOf(await page("admin"))).toContain("Back to outgoing mail");
    expect(await redirectOf(saveSetupBooksAction(form({ books: "none", payments: "none" })))).toBe("/setup?step=admin");
    expect(await storedOn()).toEqual(["quickbooks"]);
    expect(await audits()).toEqual([]);
  });
});
