import Link from "next/link";
import { notFound } from "next/navigation";
import { requireStaffPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { pieceForStaff, pieceLoans, type PastLoan } from "@/lib/lent/items";
import { calledWords } from "@/lib/lent/hand-out";
import { lostPiece, type LostPiece } from "@/lib/lent/lost";
import { pieceMidWords } from "@/lib/lent/rules";
import { partInUse } from "@/lib/settings/parts";
import { PageAnswer } from "@/app/components/page-answer";
import { CalendarDate, Card, DataTable, Drawer, KeyValue, Notice, PageHeader } from "@/app/components/ui";
import { askToPayAction, changePieceAction, markLostAction, movePieceAction, putBackInUseAction, removePieceAction, takeBackAction } from "../../actions";
import { AskToPayForm, MarkLost, PieceForm, PiecePress, PutBack, Remove, Retire } from "../../lent-forms";
import { BackBy, WhereItIs } from "../../where-it-is";

export const metadata = { title: "Lent piece" };
export const dynamic = "force-dynamic";

/**
 * One piece (docs/superpowers/specs/2026-12-22-lent-items-design.md, section 2): where it is, its size, serial number
 * and note for staff, changed in a Drawer; Take back and Mark as lost while it is lent, Set aside for repair and Retire while it is ready, Put it back in use while
 * it is set aside or lost, and Remove while it was never lent. A lost piece says who had it last and, while payments are
 * tracked by hand, offers to ask their family to pay (docs/agents/lent-items.md, "Lost"). Not found while lending is off.
 * Who has had it lists every loan but those undone, and is only for reading. Not audited: the list is the piece's, it
 * names students of many families, as the item's page does, and it shows no one family's data.
 */
export default async function LentPiecePage({ params }: { params: Promise<{ pieceId: string }> }) {
  const ctx = await requireStaffPage("Lent.Items.Read");
  if (!(await partInUse("lending"))) notFound();
  const p = await pieceForStaff((await params).pieceId);
  if (!p) notFound();
  const loans = await pieceLoans(p.id);
  const mayChange = can(ctx.effective, "Lent.Items.ReadWrite"), mayEdit = mayChange && p.itemActive;
  const free = mayEdit && p.lentTo === null, ready = free && p.state === "ready";
  const move = movePieceAction.bind(null, p.id);
  const lost = p.state === "lost" && p.lentTo === null ? await lostPiece(p.id) : null;
  const mayAsk = lost !== null && p.itemActive && lost.payments === "byHand" && lost.asked === null && can(ctx.effective, "Season.Steps.ReadWrite");
  const askLabel = lost ? `Ask ${lost.called}'s family to pay for ${p.number}` : "";
  return (
    <main className="wrap single">
      <PageAnswer head={<PageHeader title={`${p.itemName} ${p.number}`} back={{ href: `/staff/lent/${p.itemId}`, label: `Back to ${p.itemName}` }}
        lede={<><WhereItIs piece={p} lastWith={lost?.student} />{p.lentTo?.backBy && <>. Back by <BackBy backBy={p.lentTo.backBy} late={p.lentTo.late} /></>}</>}
        actions={mayEdit && p.lentTo ? <>
            <PiecePress key={p.lentTo.loanId} label="Take back" variant="filled" act={takeBackAction.bind(null, [p.lentTo.loanId])} />
            <MarkLost key={`lost-${p.lentTo.loanId}`} piece={pieceMidWords(p.itemName, p.number)} whose={`${calledWords(p.lentTo.student)}'s`} act={markLostAction.bind(null, p.lentTo.loanId)} />
          </>
          : lost && (mayEdit || (mayAsk && "steps" in lost.ask)) ? <>
            {mayEdit && <PutLostBack key={`back-${lost.loanId}`} number={p.number} lost={lost} />}
            {mayAsk && "steps" in lost.ask && (
              <Drawer param="ask" value="pay" label={askLabel} title={askLabel} variant={mayEdit ? "outlined" : "filled"}>
                <AskToPayForm label={`Ask ${lost.called}'s family to pay`} steps={lost.ask.steps} ask={askToPayAction.bind(null, lost.loanId)}
                  initial={{ title: `${p.itemName} ${p.number}`, amount: p.replacementCents === null ? "" : (p.replacementCents / 100).toFixed(2), stepId: lost.ask.steps.at(-1)!.id }} />
              </Drawer>
            )}
          </>
          : ready ? <PiecePress key="aside" label="Set aside for repair" variant="outlined" act={move.bind(null, "set_aside")} />
          : free && p.state === "set_aside" ? <PiecePress key="back" label={`Put ${p.number} back in use`} variant="filled" act={move.bind(null, "back_in_use")} /> : undefined} />}>
        {mayAsk && <p className="hint">{"steps" in lost.ask ? "You check the amount before the family is asked." : lost.ask.why}</p>}
        {lost?.asked && lost.payments === "byHand" && can(ctx.effective, "Season.Steps.Read") && (
          <>
            <p>{lost.called}&apos;s family was asked to pay for {p.number}.</p>
            <Link className="link-line" href={`/staff/seasons/${lost.asked.seasonId}/requirements/${lost.asked.requirementId}`}>See the payment</Link>
          </>
        )}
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
        {loans.length > 0 && <Card title="Who has had it" titleId="had-h"><Loans loans={loans} /></Card>}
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

/** Who has had the piece, one row for each loan. A row has no id of its own to give the page: its place in the list is its key. */
function Loans({ loans }: { loans: PastLoan[] }) {
  return (
    <DataTable caption="Loans of this piece" captionHidden rows={loans.map((l, i) => ({ ...l, key: String(i) }))} rowKey={(l) => l.key} columns={[
      { key: "student", header: "Student", rowHeader: true, cell: (l) => <>{l.student}{l.family && `, ${l.family}`}{!l.active && ", no longer active"}</> },
      { key: "lent", header: "Lent", cell: (l) => <CalendarDate iso={l.lentOn} /> },
      { key: "ended", header: "Ended", cell: (l) => (l.ended ? <>{l.ended.how === "lost" ? "Lost" : "Returned"} <CalendarDate iso={l.ended.on} /></> : "Still out") },
    ]} />
  );
}

/** Put a lost piece back in use. It asks first only where a charge may stand, since this leaves the charge as it is. */
function PutLostBack({ number, lost }: { number: string; lost: LostPiece }) {
  const label = `Put ${number} back in use`, act = putBackInUseAction.bind(null, lost.loanId);
  if (lost.payments === "books") return <PutBack label={label} act={act} warning="If the family was billed for it, you need to void that bill yourself." />;
  if (lost.payments === "byHand" && lost.asked) return <PutBack label={label} act={act} warning={`${lost.called}'s family was asked to pay for it. That payment stays until you remove it from the season.`} />;
  return <PiecePress label={label} variant="filled" act={act} />;
}
