import { notFound } from "next/navigation";
import { requireBooksPage, requireStaffAlso } from "@/lib/guards";
import { accountingOn } from "@/plugins";
import type { PageSearch } from "@/plugins/types";

export const metadata = { title: "Accounting links" };
export const dynamic = "force-dynamic";

/**
 * Which family is which customer in the club's books, drawn by the accounting plugin that is on (its slot
 * `staff.links`). For holders of the linking permission who may also see the families, refused as the guard refuses.
 */
export default async function AccountingLinksPage({ searchParams }: { searchParams: PageSearch }) {
  const ctx = await requireBooksPage("/staff/links", "Accounting.Link.ReadWrite");
  await requireStaffAlso(ctx, "Roster.Read");
  const draw = (await accountingOn())?.slots["staff.links"];
  if (!draw) notFound();
  return draw({ ctx, searchParams });
}
