import { notFound } from "next/navigation";
import { requireStaffPage } from "@/lib/guards";
import { familyRecordAt } from "@/lib/families/address";
import { accountingOn } from "@/plugins";
import { FamilyByHand } from "../by-hand";

export const metadata = { title: "Roster" };
export const dynamic = "force-dynamic";

/**
 * A family's page, addressed by the app's own family id. With no books, the family as the portal keeps it (stage 5's
 * slice P2); with an accounting plugin on, its page, with what the books hold (the slot `staff.familyPages`, slice P7).
 */
export default async function RosterEntryPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireStaffPage("Roster.Read");
  const { id } = await params;
  // The app's own family id (stage 3 of the app-owned families spec): anything that isn't a family record's answers 404.
  const familyId = await familyRecordAt(id);
  if (!familyId) notFound();
  // With no books, the family as the portal keeps it (stage 5's slice P2): nothing of the books is read.
  const books = (await accountingOn())?.slots["staff.familyPages"];
  if (!books) return (await FamilyByHand({ ctx, familyId })) ?? notFound();
  return books.family({ ctx, familyId });
}
