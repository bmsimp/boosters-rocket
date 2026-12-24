import { eq, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { setting } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import { PAYMENTS_SETTING } from "@/lib/settings/payments";
import { accountingPlugins, pluginsOn } from "@/plugins";
import { PLUGINS_ON_KEY } from "@/plugins/types";
import { setupAsksForClub } from "./club-step";
import { getSetupState, updateSetupState, SETUP_STATE_KEY, type SetupBooks } from "./state";

/**
 * Setup's "Your books" step (stage 5's slice P8; docs/superpowers/specs/2026-11-28-accounting-plugin-design.md,
 * section 2, "With no accounting at all", and mock screen 1): one of the accounting systems in this release, or none, with the
 * payments choice (section 2a). Choosing only records the choice: the system is turned on, and the first Admin connects
 * it after setup from Settings, since connecting needs an Admin who is signed in.
 */

/** Where to send someone who tries to reach the First Admin step before the books are chosen. */
export const BOOKS_FIRST_URL = "/setup?step=books&error=books_first";

/** What the step's form sends: the books, and with none, how payments are kept track of. */
export type BooksAnswer = { books: string; byHand?: undefined } | { books: "none"; byHand: boolean };

/** The accounting systems the step offers, each in its plugin's own words. */
export const booksOffered = (): { value: string; label: string; hint: string }[] =>
  accountingPlugins().map((p) => ({ value: p.key, label: p.name, hint: p.offer.setupHint }));

/** The form's two fields, checked: anything but the words the page sends is refused. */
export function parseBooksForm(books: unknown, payments: unknown): BooksAnswer | null {
  if (typeof books === "string" && accountingPlugins().some((p) => p.key === books)) return { books };
  if (books === "none" && (payments === "byHand" || payments === "none")) return { books, byHand: payments === "byHand" };
  return null;
}

/** Whether `plugins.on` is stored at all: every installation that finished setup has it (migration 0062, or this step). */
async function pluginsStored(tx: Tx | typeof db = db): Promise<boolean> {
  const [row] = await tx.select({ key: setting.key }).from(setting).where(eq(setting.key, PLUGINS_ON_KEY));
  return row !== undefined;
}

/**
 * Whether setup asks for the books: when nothing says which are on yet (a new installation), and once asked, for the
 * rest of that setup. A setup reopened on an existing installation has `plugins.on` stored and keeps the accounting
 * system it has, whoever its Admins are (turning it off is Settings' own step). Not by the count of Admins: the first
 * Admin is made at sign-in, before the finish, and the books must still be owed then.
 */
export async function setupAsksForBooks(tx: Tx | typeof db = db): Promise<boolean> {
  return (await getSetupState(tx as Tx)).books !== null || !(await pluginsStored(tx));
}

/** Whether the First Admin step, and the finish, must wait for the books: asked, and not chosen yet. */
export async function booksStepOwed(tx: Tx | typeof db = db): Promise<boolean> {
  return (await getSetupState(tx as Tx)).books === null && (await setupAsksForBooks(tx));
}

/**
 * What the step's form starts from: the answer given, or on an installation that has no `plugins.on` but has Admins
 * already (one reopened before it was stored), QuickBooks, as every such club is; else No accounting system.
 */
export async function booksShown(): Promise<SetupBooks> {
  const given = (await getSetupState()).books;
  // An answer this release no longer offers (a plugin since taken out) reads as none.
  if (given !== null) return booksOffered().some((b) => b.value === given) ? given : "none";
  return (await setupAsksForClub()) ? "none" : "quickbooks";
}

/**
 * Records the answer, in one transaction with its audit row (`setup.books.save`): of the accounting systems, `plugins.on` holds
 * the one chosen alone, or none (a plugin of another kind that is on stays on); with none, the payments choice is stored too (with one, the stored choice is left as it is: its books
 * meet payments). The step moves on to the first Admin. Saving again replaces the answer. Taken under the lock the
 * finish takes, and refused (false) unless setup is still open and asks for the books.
 */
export async function saveSetupBooks(answer: BooksAnswer, ip: string | null): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('booster.setup'))`);
    const before = await getSetupState(tx);
    if (before.status !== "open" || !(await setupAsksForBooks(tx))) return false;
    const kept = (await pluginsOn(tx, { hold: true })).filter((p) => p.kind !== "accounting").map((p) => p.key);
    const on = [...(answer.books === "none" ? [] : [answer.books]), ...kept];
    await tx.insert(setting).values({ key: PLUGINS_ON_KEY, value: on })
      .onConflictDoUpdate({ target: setting.key, set: { value: on, updatedAt: new Date() } });
    if (answer.byHand !== undefined) {
      const value = { byHand: answer.byHand };
      await tx.insert(setting).values({ key: PAYMENTS_SETTING, value })
        .onConflictDoUpdate({ target: setting.key, set: { value, updatedAt: new Date() } });
    }
    const books: SetupBooks = answer.books;
    await updateSetupState({ books, step: "admin" }, tx);
    await writeAudit({ actor: { door: "system", id: null, label: "setup" }, action: "setup.books.save", targetType: "setting", targetId: SETUP_STATE_KEY,
      before: { books: before.books }, after: { books, pluginsOn: on, ...(answer.byHand !== undefined ? { paymentsByHand: answer.byHand } : {}) }, ip }, tx);
    return true;
  });
}
