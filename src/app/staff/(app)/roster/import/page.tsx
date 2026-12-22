import { notFound } from "next/navigation";
import { requireStaffAlso, requireStaffPage } from "@/lib/guards";
import { familiesByHand } from "@/plugins";
import { ImportFamilies } from "./import-families";
import { checkFileAction, saveFamiliesAction } from "./actions";

export const metadata = { title: "Add families from a spreadsheet" };
export const dynamic = "force-dynamic";

/**
 * Add families from a spreadsheet (docs/superpowers/specs/2026-12-21-spreadsheet-import-design.md), for a club with no
 * books: Not found while any are on, which bring their own reviewed import. The page itself reads no family; what a
 * file holds, and whom it names, comes from its actions.
 */
export default async function ImportFamiliesPage() {
  const ctx = await requireStaffPage("Roster.Family.ReadWrite");
  await requireStaffAlso(ctx, "Roster.Read");
  if (!(await familiesByHand())) notFound();
  return <ImportFamilies check={checkFileAction} save={saveFamiliesAction} />;
}
