import { notFound } from "next/navigation";
import { requireBooksPage } from "@/lib/guards";
import { accountingOn } from "@/plugins";
import type { PageSearch } from "@/plugins/types";

export const metadata = { title: "Balances" };
export const dynamic = "force-dynamic";

/** What each family owes, drawn by the accounting plugin that is on (its slot `staff.balances`), which audits the read. */
export default async function BalancesPage({ searchParams }: { searchParams: PageSearch }) {
  const ctx = await requireBooksPage("/staff/balances", "Finance.Balance.Read");
  const draw = (await accountingOn())?.slots["staff.balances"];
  if (!draw) notFound();
  return draw({ ctx, searchParams });
}
