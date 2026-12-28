import type { ReactNode } from "react";
import { CalendarDate } from "@/app/components/calendar-date";
import { LocalTime } from "@/app/components/local-time";
import { LinkButton } from "@/app/components/ui";
import { OneButton } from "@/app/staff/(app)/seasons/forms";
import type { RequirementBoxAsk } from "@/plugins/types";
import { billsPage } from "../bills/address";
import { listItems, itemsReadAt, requirementPaidBy } from "../money/items";
import { PaymentItemForm } from "./payment-item";
import { chooseItemAction, readItemsAction } from "./item-actions";

/**
 * The "Paid by" box of a payment requirement's page while payments are met by the books (the slot
 * `seasons.requirementBoxes`): the QuickBooks product or service it is met by, and the list to choose it from. A server
 * component; the form is given only what it shows.
 */
async function PaidByBox({ requirementId, appliesTo, rosterTag, canChange, mayBill }: RequirementBoxAsk) {
  const [{ item, countFrom }, items, itemsAt] = await Promise.all([requirementPaidBy(requirementId), listItems(), itemsReadAt()]);
  return (
    <section className="box" aria-labelledby="item-h"><h2 id="item-h">Paid by</h2>
      <p>{item
        ? <>Met for {appliesTo === "family" ? "a family when its invoices" : "a student when the invoices raised on that student"} carrying <b>{item.name ?? `the QuickBooks product or service numbered ${item.qboId}`}</b>{countFrom && <>, dated <CalendarDate iso={countFrom} /> or later,</>} are all paid. Parents read &ldquo;Paid&rdquo;, &ldquo;Not paid yet&rdquo; with what is left to pay, or &ldquo;No invoice yet&rdquo;.</>
        : <>No product or service is chosen yet, so it reads &ldquo;No invoice yet&rdquo; for everyone.</>}</p>
      {item && !item.active && <p className="hint">It isn&apos;t an active product or service in the list last read from QuickBooks.</p>}
      {mayBill && item && <div className="row-actions"><LinkButton href={billsPage(requirementId)}>{appliesTo === "family" ? "Bill families" : "Bill students"}</LinkButton></div>}
      {canChange && (
        <>
          {items.length === 0
            ? <p className="hint">No list of products and services has been read from QuickBooks yet.</p>
            : <PaymentItemForm chosen={item?.qboId ?? null} countFrom={countFrom} save={chooseItemAction.bind(null, requirementId, rosterTag)}
                items={[...items.filter((i) => i.active || i.qboId === item?.qboId).map((i) => ({ qboId: i.qboId, label: i.active ? i.name : `${i.name} (inactive)` })),
                  ...(item && !items.some((i) => i.qboId === item.qboId) ? [{ qboId: item.qboId, label: `Number ${item.qboId} (not in the list)` }] : [])]} />}
          {itemsAt && <p className="hint">The list was read from QuickBooks <LocalTime iso={itemsAt} />.</p>}
          <OneButton label="Read the list from QuickBooks" pendingLabel="Reading…" act={readItemsAction} />
        </>
      )}
    </section>
  );
}

export const paidByBox = (ask: RequirementBoxAsk): ReactNode => <PaidByBox {...ask} />;
