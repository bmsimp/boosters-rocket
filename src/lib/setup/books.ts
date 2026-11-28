import { db } from "@/lib/db/client";
import { setting } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import { PAYMENTS_SETTING } from "@/lib/settings/payments";
import { PLUGINS_ON_KEY } from "@/plugins/types";
import { setupAsksForClub } from "./club-step";
import { getSetupState, updateSetupState, SETUP_STATE_KEY, type SetupBooks } from "./state";

/**
 * Setup's "Your books" step (stage 5's slice P8; docs/superpowers/specs/2026-11-28-accounting-plugin-design.md,
 * section 2, "With no accounting at all", and mock screen 1): QuickBooks Online, or no accounting system, with the
 * payments choice (section 2a). Choosing only records the choice: QuickBooks is turned on, and the first Admin connects
 * it after setup from Settings, since connecting needs an Admin who is signed in.
 */

/** Where to send someone who tries to reach the First Admin step before the books are chosen. */
export const BOOKS_FIRST_URL = "/setup?step=books&error=books_first";

/** What the step's form sends: the books, and with none, how payments are kept track of. */
export type BooksAnswer = { books: "quickbooks" } | { books: "none"; byHand: boolean };

/** The form's two fields, checked: anything but the words the page sends is refused. */
export function parseBooksForm(books: unknown, payments: unknown): BooksAnswer | null {
  if (books === "quickbooks") return { books };
  if (books === "none" && (payments === "byHand" || payments === "none")) return { books, byHand: payments === "byHand" };
  return null;
}

/**
 * Whether setup asks for the books: on a new installation only, as it asks for the club. A setup reopened on an existing
 * installation keeps the accounting system it has (turning it off is Settings' own step).
 */
export const setupAsksForBooks = setupAsksForClub;

/** Whether the First Admin step must wait for the books: a new installation where they haven't been chosen yet. */
export async function booksStepOwed(): Promise<boolean> {
  return (await setupAsksForBooks()) && (await getSetupState()).books === null;
}

/**
 * Records the answer, in one transaction with its audit row (`setup.books.save`): `plugins.on` is QuickBooks alone, or
 * empty; with none, the payments choice is stored too (with QuickBooks, the stored choice is left as it is: its books
 * meet payments). The step moves on to the first Admin. Saving again replaces the answer.
 */
export async function saveSetupBooks(answer: BooksAnswer, ip: string | null): Promise<void> {
  const on = answer.books === "quickbooks" ? ["quickbooks"] : [];
  await db.transaction(async (tx) => {
    const before = await getSetupState(tx);
    await tx.insert(setting).values({ key: PLUGINS_ON_KEY, value: on })
      .onConflictDoUpdate({ target: setting.key, set: { value: on, updatedAt: new Date() } });
    if (answer.books === "none") {
      const value = { byHand: answer.byHand };
      await tx.insert(setting).values({ key: PAYMENTS_SETTING, value })
        .onConflictDoUpdate({ target: setting.key, set: { value, updatedAt: new Date() } });
    }
    const books: SetupBooks = answer.books;
    await updateSetupState({ books, step: "admin" }, tx);
    await writeAudit({ actor: { door: "system", id: null, label: "setup" }, action: "setup.books.save", targetType: "setting", targetId: SETUP_STATE_KEY,
      before: { books: before.books }, after: { books, pluginsOn: on, ...(answer.books === "none" ? { paymentsByHand: answer.byHand } : {}) }, ip }, tx);
  });
}
