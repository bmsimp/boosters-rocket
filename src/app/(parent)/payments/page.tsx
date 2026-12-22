import { notFound } from "next/navigation";
import { requireParentPage } from "@/lib/guards";
import { pluginOfPage } from "@/plugins";

export const metadata = { title: "Payments" };

/** What the family owes and has paid, drawn by the accounting plugin that is on (its slot `parent.payments`); with none that names it there are no payments here to show. */
export default async function PaymentsPage() {
  const ctx = await requireParentPage("/payments");
  const draw = (await pluginOfPage("/payments"))?.slots["parent.payments"];
  if (!draw) notFound();
  return draw(ctx);
}
