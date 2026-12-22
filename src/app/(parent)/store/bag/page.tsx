import { notFound } from "next/navigation";
import { requireParentPage } from "@/lib/guards";
import { bagAtTable, myBag } from "@/lib/store/my-store";
import { piecesWords } from "@/lib/store/rules";
import { bagShipping } from "@/lib/store/shipping";
import { NO_ADDRESS, pickupOnlyWords, startAddress } from "@/lib/store/shipping-rules";
import { payWayOf, payWords, storeWhere } from "@/lib/store/where";
import { readMyDetails } from "@/lib/parents/my-family";
import { recordLinks } from "@/plugins/index";
import { activeFamilyOf } from "@/lib/families/session-family";
import { Card, EmptyState, LinkButton, PageHeader } from "../../../components/ui";
import { BagLines } from "./bag-lines";
import { checkoutAction, setBagQuantityAction } from "../actions";

export const metadata = { title: "Your bag" };
export const dynamic = "force-dynamic";

/**
 * The family's bag (the store spec, section 2, the owner's answer 4): every line with its quantity to change and
 * Remove, the total, and one checkout for the whole bag, whose words say where the family will pay. A line no longer
 * available, or short of stock, says so and must be changed before checkout. The bag is the family's own, read by the
 * session's family alone; each line's form is given only what it shows and its own id.
 *
 * When the club ships and the whole bag can go, the family chooses to pick it up or have it shipped, and gives an
 * address, which starts as the mailing address the portal holds for the signed-in guardian
 * (docs/superpowers/specs/2026-12-22-store-shipping-design.md, section 2).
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
  const words = canGo ? payWords(way, bag.totalCents) : { button: "Check out", line: "" };
  const offer = bag.lines.length > 0 ? await bagShipping(bag.lines, way) : { kind: "none" as const };
  const mine = offer.kind === "offered" && bag.ready ? await readMyDetails(ctx, await recordLinks().shape()) : null;
  const shipping = offer.kind === "pickup_only" ? { kind: "pickup_only" as const, words: pickupOnlyWords(offer.items, offer.more) }
    : offer.kind === "offered" && bag.ready ? { kind: "offered" as const, cents: offer.cents, stamp: bag.stampToShip(offer.cents),
      button: payWords(way, bag.totalCents + offer.cents).button, start: mine ? startAddress(mine.name, mine.values) : NO_ADDRESS }
    : null;
  return (
    <main className="wrap single">
      <PageHeader title="Your bag" back={{ href: "/store", label: "Back to the store" }} lede={piecesWords(bag.pieces)} />
      {bag.lines.length === 0 ? (
        <Card><EmptyState title="Your bag is empty." action={<LinkButton href="/store">Go to the store</LinkButton>}>Add something from the store, then check out here.</EmptyState></Card>
      ) : (
        <Card title="In your bag" titleId="bag-h">
          <BagLines lines={bag.lines.map((l) => ({ id: l.id, itemName: l.itemName, optionName: l.optionName, forName: l.forName, quantity: l.quantity,
            priceCents: l.priceCents, upTo: l.upTo, problem: l.problem }))}
            totalCents={bag.totalCents} stamp={bag.stamp} ready={bag.ready} button={words.button} line={words.line} shipping={shipping}
            setQuantity={setBagQuantityAction} checkout={checkoutAction} />
        </Card>
      )}
    </main>
  );
}
