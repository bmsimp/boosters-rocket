import type { AppFamilyId } from "@/lib/families/ids";
import { bagPieces, readyToPickUp } from "@/lib/store/my-store";
import { piecesWords } from "@/lib/store/rules";
import { Card, LinkButton } from "../../components/ui";

/**
 * Home's store card (the store spec, the owner's answer 3: on a phone the store is reached from here, not a tab): the
 * family's orders ready to pick up and what is in its bag, in one line, and the way in. Drawn only while the club has a
 * store; the family is the session's.
 */
export async function HomeStoreCard({ familyId }: { familyId: AppFamilyId }) {
  const [ready, pieces] = await Promise.all([readyToPickUp(familyId), bagPieces(familyId)]);
  const said = [
    ready > 0 && `${ready} ${ready === 1 ? "order is" : "orders are"} ready to pick up.`,
    pieces > 0 && `${piecesWords(pieces)} in your bag.`,
  ].filter(Boolean).join(" ");
  return (
    <Card title="Club store" titleId="home-store-h" description={said || "Spirit wear, tickets and fundraisers."}>
      <div className="box-foot"><LinkButton variant="tonal" href="/store">Open the store</LinkButton></div>
    </Card>
  );
}
