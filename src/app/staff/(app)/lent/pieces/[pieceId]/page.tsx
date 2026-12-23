import { notFound } from "next/navigation";
import { requireStaffPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { pieceForStaff } from "@/lib/lent/items";
import { partInUse } from "@/lib/settings/parts";
import { PageAnswer } from "@/app/components/page-answer";
import { Card, Drawer, KeyValue, Notice, PageHeader } from "@/app/components/ui";
import { changePieceAction, movePieceAction, removePieceAction, takeBackAction } from "../../actions";
import { PieceForm, PiecePress, Remove, Retire } from "../../lent-forms";
import { BackBy, WhereItIs } from "../../where-it-is";

export const metadata = { title: "Lent piece" };
export const dynamic = "force-dynamic";

/**
 * One piece (docs/superpowers/specs/2026-12-22-lent-items-design.md, section 2): where it is, its size, serial number
 * and note for staff, changed in a Drawer; Take back while it is lent, Set aside for repair and Retire while it is ready, Put it back in use while
 * it is set aside, and Remove while it was never lent. Not found while lending is off. Not audited: it names at most
 * the one student who has the piece, as the item's page does.
 */
export default async function LentPiecePage({ params }: { params: Promise<{ pieceId: string }> }) {
  const ctx = await requireStaffPage("Lent.Items.Read");
  if (!(await partInUse("lending"))) notFound();
  const p = await pieceForStaff((await params).pieceId);
  if (!p) notFound();
  const mayChange = can(ctx.effective, "Lent.Items.ReadWrite"), mayEdit = mayChange && p.itemActive;
  const free = mayEdit && p.lentTo === null, ready = free && p.state === "ready";
  const move = movePieceAction.bind(null, p.id);
  return (
    <main className="wrap single">
      <PageAnswer head={<PageHeader title={`${p.itemName} ${p.number}`} back={{ href: `/staff/lent/${p.itemId}`, label: `Back to ${p.itemName}` }}
        lede={<><WhereItIs piece={p} />{p.lentTo?.backBy && <>. Back by <BackBy backBy={p.lentTo.backBy} late={p.lentTo.late} /></>}</>}
        actions={mayEdit && p.lentTo ? <PiecePress key={p.lentTo.loanId} label="Take back" variant="filled" act={takeBackAction.bind(null, [p.lentTo.loanId])} />
          : ready ? <PiecePress key="aside" label="Set aside for repair" variant="outlined" act={move.bind(null, "set_aside")} />
          : free && p.state === "set_aside" ? <PiecePress key="back" label={`Put ${p.number} back in use`} variant="filled" act={move.bind(null, "back_in_use")} /> : undefined} />}>
        {!mayChange && <Notice tone="info" live="none">Only staff who may keep the lent items can change them.</Notice>}
        {mayChange && !p.itemActive && <Notice tone="info" live="none">{p.itemName} is retired, so its pieces can&apos;t be changed.</Notice>}
        <Card title="About this piece" titleId="about-h" actions={mayEdit ? (
          <Drawer param="change" value="piece" label="Change this piece" variant="outlined">
            <PieceForm initial={{ size: p.size ?? "", serialNumber: p.serialNumber ?? "", note: p.staffNote ?? "" }} save={changePieceAction.bind(null, p.id)} />
          </Drawer>
        ) : undefined}>
          {p.size === null && p.serialNumber === null && p.staffNote === null ? <p>No size, serial number or note yet.</p> : (
            <KeyValue items={[
              p.size !== null && { key: "size", label: "Size", value: p.size },
              p.serialNumber !== null && { key: "serial", label: "Serial number", value: p.serialNumber },
              p.staffNote !== null && { key: "note", label: "Note for staff", value: p.staffNote },
            ]} />
          )}
        </Card>
        {(ready || (free && !p.everLent)) && (
          <Card title={!ready ? "Remove" : p.everLent ? "Retire" : "Retire or remove"} titleId="end-h"
            description={!ready ? "For a piece added by mistake." : p.everLent ? "For a piece that is worn out or gone." : "Retire a piece that is worn out or gone. Remove one added by mistake."}>
            <div className="row-actions">
              {ready && <Retire label="Retire this piece" cancelLabel="Keep it in use" act={move.bind(null, "retire")}
                consequence="It stays on the list for the record, and you can't bring it back into use." />}
              {!p.everLent && <Remove label="Remove this piece" goTo={`/staff/lent/${p.itemId}`} act={removePieceAction.bind(null, p.id)} consequence="It leaves the list for good." />}
            </div>
          </Card>
        )}
      </PageAnswer>
    </main>
  );
}
