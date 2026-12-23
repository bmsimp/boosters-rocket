import { notFound } from "next/navigation";
import { requireParentPage } from "@/lib/guards";
import { bagAtTable, myBag } from "@/lib/store/my-store";
import { piecesWords } from "@/lib/store/rules";
import { mayAddTax, payWayOf, payWords, storeWhere } from "@/lib/store/where";
import { activeFamilyOf } from "@/lib/families/session-family";
import { Card, EmptyState, LinkButton, PageHeader } from "../../../components/ui";
import { BagLines } from "./bag-lines";
import { codeWords, offWords } from "../store-parts";
import { checkoutAction, putCodeInBagAction, removeCodeAction, setBagQuantityAction } from "../actions";

export const metadata = { title: "Your bag" };
export const dynamic = "force-dynamic";

/**
 * The family's bag (the store spec, section 2, the owner's answer 4): every line with its quantity to change and
 * Remove, the total, and one checkout for the whole bag, whose words say where the family will pay. A line no longer
 * available, or short of stock, says so and must be changed before checkout. While the club has a discount code running,
 * one field takes it; a code that works is a line over the total, and the total is what is left. The bag is the family's own, read by the
 * session's family alone; each line's form is given only what it shows and its own id.
 */
export default async function BagPage() {
  const ctx = await requireParentPage("/store/bag");
  const w = await storeWhere();
  if (!(await payWayOf(w)) || !(await activeFamilyOf(ctx.familyId))) notFound();
  const held = await myBag(ctx.familyId, w);
  // A line that is only short of stock can still go once it is lowered; with none that can, no way to pay is named.
  const payable = held.lines.filter((l) => l.problem?.kind !== "unavailable");
  // How this family pays for what is in its bag: online through the books, or at the booster table (no link, or an item with no product there).
  const way = (await payWayOf(w, undefined, { familyId: ctx.familyId, itemIds: payable.map((l) => l.itemId) }))!;
  const bag = payable.length > 0 && way.kind === "table" ? bagAtTable(held) : held;
  const canGo = bag.lines.some((l) => l.problem?.kind !== "unavailable" && l.problem?.kind !== "online_only");
  // The service's page may add sales tax: the total is then before it, and the button names no amount.
  const taxed = canGo && way.kind === "provider" && (await mayAddTax(way.plugin));
  // Its code left nothing to pay: there is then no payment page, and nothing for tax to be added to.
  const free = bag.discount !== null && bag.totalCents === 0;
  const words = canGo ? payWords(way, bag.totalCents, taxed, free) : { button: "Check out", line: "" };
  return (
    <main className="wrap single">
      <PageHeader title="Your bag" back={{ href: "/store", label: "Back to the store" }} lede={piecesWords(bag.pieces)} />
      {bag.lines.length === 0 ? (
        <Card><EmptyState title="Your bag is empty." action={<LinkButton href="/store">Go to the store</LinkButton>}>Add something from the store, then check out here.</EmptyState></Card>
      ) : (
        <Card title="In your bag" titleId="bag-h">
          <BagLines lines={bag.lines.map((l) => ({ id: l.id, itemName: l.itemName, optionName: l.optionName, forName: l.forName, quantity: l.quantity,
            priceCents: l.priceCents, upTo: l.upTo, problem: l.problem }))}
            totalCents={bag.totalCents} stamp={bag.stamp} ready={bag.ready} totalLabel={taxed && !free ? "Total before tax" : "Total"} button={words.button} line={words.line}
            code={bag.discount ? { line: codeWords(bag.discount), off: offWords(bag.discount.cents) } : null} takesCode={bag.takesCode} stopped={bag.stopped}
            putCode={putCodeInBagAction} removeCode={removeCodeAction}
            setQuantity={setBagQuantityAction} checkout={checkoutAction} />
        </Card>
      )}
    </main>
  );
}
