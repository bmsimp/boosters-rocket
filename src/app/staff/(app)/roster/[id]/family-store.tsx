import type { StaffCtx } from "@/lib/guards";
import type { AppFamilyId } from "@/lib/families/ids";
import { can } from "@/lib/permissions/effective";
import { writeAudit } from "@/lib/audit/log";
import { orderWords } from "@/lib/store/rules";
import { familyOrdersForStaff } from "@/lib/store/table";
import { OrderTotal } from "../../store/order-total";
import { Card, DataTable, LinkButton, LocalTime, StatusBadge, type Tone } from "@/app/components/ui";

/**
 * A family's store orders on its staff page (the store spec, section 3), the same whichever store the club chose and
 * with or without the books: what it ordered, for whom, where each stands, and staff's note on an order paid at the
 * booster table. For staff who may see store orders; drawn only when the family has some, and that read recorded first
 * (`store.orders.family.read`), naming the app's family. The presses are on Store orders. Called and awaited by the page
 * itself (`{await familyStoreOrders(...)}`), not drawn as an async child, so the page renders in one pass.
 */
export async function familyStoreOrders({ ctx, familyId }: { ctx: StaffCtx; familyId: AppFamilyId }) {
  if (!can(ctx.effective, "Store.Orders.Read")) return null;
  const orders = await familyOrdersForStaff(familyId);
  if (orders.length === 0) return null;
  await writeAudit({ actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, action: "store.orders.family.read", permission: "Store.Orders.Read",
    targetType: "family", targetId: String(familyId), after: { orders: orders.length }, ip: ctx.ip });
  return (
    <Card title="Store orders" titleId="entry-store-h" actions={<LinkButton variant="outlined" size="sm" href="/staff/store/orders?show=all">Open Store orders</LinkButton>}>
      <DataTable caption="This family's store orders, newest first" captionHidden rows={orders} rowKey={(o) => o.id} columns={[
        { key: "when", header: "Placed", cell: (o) => <LocalTime iso={o.placedAt.toISOString()} dateOnly /> },
        { key: "items", header: "Items", rowHeader: true, cell: (o) => o.items },
        { key: "for", header: "For", cell: (o) => o.forNames },
        { key: "total", header: "Total", numeric: true, cell: (o) => <OrderTotal totalCents={o.totalCents} tax={o.tax} /> },
        { key: "state", header: "State", cell: (o) => { const w = orderWords(o.state, o.pickedUp, o.ship); return <StatusBadge tone={w.tone as Tone}>{w.words}</StatusBadge>; } },
        { key: "note", header: "Note for staff", cell: (o) => o.staffNote ?? "" },
      ]} />
    </Card>
  );
}
