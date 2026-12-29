import Link from "next/link";
import type { StaffCtx } from "@/lib/guards";
import type { AppFamilyId } from "@/lib/families/ids";
import { can } from "@/lib/permissions/effective";
import { lentToFamily, type FamilyLentRow } from "@/lib/lent/on-records";
import { partInUse } from "@/lib/settings/parts";
import { LateOrNot } from "../../lent/where-it-is";
import { CalendarDate, Card, DataTable } from "@/app/components/ui";

/**
 * What a family's active students have from the club, on its staff page, with or without the books: each piece, its
 * student and its back-by date. For staff who may see the lent items; drawn only while lending is on and one of them has
 * something. Called and awaited by the page itself, as the store's box is (family-store.tsx), after the page has
 * recorded its read of the family.
 */
export async function familyLent({ ctx, familyId }: { ctx: StaffCtx; familyId: AppFamilyId }) {
  if (!can(ctx.effective, "Lent.Items.Read") || !(await partInUse("lending"))) return null;
  const rows = await lentToFamily(familyId);
  if (rows.length === 0) return null;
  return (
    <Card title="Lent items" titleId="entry-lent-h">
      <DataTable caption="What this family's students have from the club" captionHidden rows={rows} rowKey={(r) => r.pieceId} columns={[
        { key: "piece", header: "Piece", rowHeader: true, cell: (r) => <Link href={`/staff/lent/pieces/${r.pieceId}`}>{r.item} {r.number}</Link> },
        { key: "student", header: "Student", cell: (r) => r.student },
        ...(rows.some((r) => r.size !== null) ? [{ key: "size", header: "Size", cell: (r: FamilyLentRow) => r.size }] : []),
        ...(rows.some((r) => r.backBy !== null) ? [{ key: "back", header: "Back by", cell: (r: FamilyLentRow) => r.backBy && <CalendarDate iso={r.backBy} /> }] : []),
        ...(rows.some((r) => r.late) ? [{ key: "late", header: "Status", cell: (r: FamilyLentRow) => <LateOrNot backBy={r.backBy} late={r.late} /> }] : []),
      ]} />
    </Card>
  );
}
