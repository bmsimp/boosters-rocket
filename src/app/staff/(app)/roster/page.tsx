import { requireStaffPage } from "@/lib/guards";
import { accountingOn } from "@/plugins";
import { FamiliesByHand } from "./by-hand";

export const metadata = { title: "Roster" };
export const dynamic = "force-dynamic";

/**
 * The Families list: the portal's own families. With no books, as the portal keeps them (stage 5's slice P2); with an
 * accounting plugin on, its list, with what the books hold for each (the slot `staff.familyPages`, slice P7).
 */
export default async function RosterPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireStaffPage("Roster.Read");
  const sp = await searchParams;
  const typed = (typeof sp.q === "string" ? sp.q : Array.isArray(sp.q) ? sp.q[0] ?? "" : "").trim().slice(0, 100);
  // With no books, the portal's own families alone (stage 5's slice P2): nothing below reads QuickBooks.
  const books = (await accountingOn())?.slots["staff.familyPages"];
  if (!books) return FamiliesByHand({ ctx, typed });
  return books.list({ ctx, typed });
}
