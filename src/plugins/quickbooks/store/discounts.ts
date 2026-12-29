// Whether QuickBooks lets an invoice carry a discount, so whether the club's store takes codes while it is paid through
// QuickBooks (issue #467): the company's own preference, as last read into `quickbooks.store.books` by the staff-only
// ./catalog.ts, which this module never names. It asks QuickBooks nothing: a parent's page calls it. It reads one
// setting and no family, and it is parent code (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts).
import "server-only";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, type Tx } from "@/lib/db/client";
import { setting } from "@/lib/db/schema";
import { getRosterSource } from "@/plugins/quickbooks/books/source";

/** What the store keeps of the company's books (./catalog.ts writes it). */
export const BOOKS_KEY = "quickbooks.store.books";
// One kept before the preference was read has no such answer: it is then not known, until the next day's read.
const answer = z.object({ realmId: z.string(), allowsDiscounts: z.boolean().nullable().optional() });

/** The slot `store.checkout`'s `codesNow`: QuickBooks allows discounts (`yes`), doesn't (`off`), or it was never read from this company. */
export async function discountsNow(tx?: Tx): Promise<"yes" | "off" | "unknown"> {
  const realmId = await getRosterSource(tx);
  const [row] = await (tx ?? db).select({ value: setting.value }).from(setting).where(eq(setting.key, BOOKS_KEY));
  const v = answer.safeParse(row?.value);
  if (!v.success || realmId === null || v.data.realmId !== realmId || typeof v.data.allowsDiscounts !== "boolean") return "unknown";
  return v.data.allowsDiscounts ? "yes" : "off";
}
