import Link from "next/link";
import { notFound } from "next/navigation";
import { requireStaffPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { isUuid } from "@/lib/seasons/ids";
import { describeRequirement, getRequirementSetup } from "@/lib/seasons/setup";
import { candidatesFor, loadSeasonFamilies } from "@/lib/seasons/subjects";
import { groupChoices } from "@/lib/groups/groups";
import { groupsOfRequirements } from "@/lib/groups/requirements";
import { NOBODY_SEEN_WORDS, NOBODY_WORDS, groupsWords } from "@/lib/groups/words";
import { currentRosterTag } from "@/lib/seasons/roster-lock";
import { CalendarDate } from "@/app/components/calendar-date";
import { Drawer, LinkButton, PageHeader } from "@/app/components/ui";
import { dateWords, shiftTimeWords } from "@/lib/volunteer/clock";
import { shiftsCountingToward } from "@/lib/volunteer/setup";
import { CoverageForm, OneButton, RequirementForm } from "../../../forms";
import { moveRequirementAction, removeRequirementAction, setCoverageAction, updateRequirementAction } from "../../../actions";
import { FormTemplateBox } from "../../../form-template";
import { OwedForm } from "../../../paid-forms";
import { setOwedAction } from "../../../payment-actions";
import { Notice } from "@/app/components/notice";
import { formatMoney } from "@/lib/cents";
import { NOT_TRACKED_WORDS, paymentTracking } from "@/lib/settings/payments";
import { LENDING_OFF_WORDS } from "@/lib/seasons/kinds";
import { partInUse } from "@/lib/settings/parts";
import { accountingOn } from "@/plugins";

export const metadata = { title: "Requirement" };
export const dynamic = "force-dynamic";

export default async function RequirementPage({ params }: { params: Promise<{ id: string; requirementId: string }> }) {
  const ctx = await requireStaffPage("Season.Steps.Read");
  const { id, requirementId } = await params;
  const found = isUuid(id) && isUuid(requirementId) ? await getRequirementSetup(requirementId) : null;
  // The address names the season too: a requirement asked for under another season isn't there.
  if (!found || found.season.id !== id) notFound();
  const { requirement: r, step, season, recorded, answered, billed, place } = found;
  const canChange = can(ctx.effective, "Season.Steps.ReadWrite");
  // The tag first: a change of company before the roster is read leaves it the older one, and the save is refused.
  const rosterTag = await currentRosterTag();
  const families = await loadSeasonFamilies();
  const candidates = candidatesFor(r.appliesTo, families);
  // The chosen list names the app's own families or students; the page and the form carry their ids as text.
  const chosen = new Set(r.coveredIds.map(String));
  const onRoster = new Set(candidates.map((c) => String(c.id)));
  const noun = r.appliesTo === "family" ? "families" : "students";
  // Of a group, only its name and counts: who is in one is for staff who may see the roster, on the group's own page.
  const [on, offered] = await Promise.all([groupsOfRequirements([r.id]).then((of) => of.get(r.id) ?? []), canChange ? groupChoices({ reach: r.appliesTo, alsoOn: r.id }) : []]);
  const askedNow = [...chosen].filter((id) => onRoster.has(id));
  const mayKeepGroups = can(ctx.effective, "Calendar.Groups.ReadWrite") && can(ctx.effective, "Roster.Read");
  // How payments are met now (stage 5's slices P5 and P5b): the books' product or service while an accounting system is
  // on, an amount owed while they are tracked by hand, or nothing while they aren't tracked. A buy-out is billed in the
  // books, so it is offered only while one is on.
  const payments = (await paymentTracking()).kind;
  // The books' boxes are the accounting plugin's (slice P7): the product or service a payment is met by, and the buy-out.
  const books = await accountingOn();
  const ask = { requirementId: r.id, appliesTo: r.appliesTo, unit: r.amountUnit, rosterTag, canChange, mayBill: can(ctx.effective, "Finance.Invoices.ReadWrite") };
  const paidBy = r.kind === "payment" && payments === "books" ? await books?.slots["seasons.requirementBoxes"]?.payment(ask) : null;
  const each = r.appliesTo === "family" ? "each family" : "each student";
  const offersBuyouts = Boolean(books?.slots["volunteer.requirementOffers"]);
  const buyout = r.kind === "volunteer" && offersBuyouts ? await books?.slots["seasons.requirementBoxes"]?.volunteer(ask) : null;
  const seesVolunteer = can(ctx.effective, "Volunteer.Event.Read");
  const shifts = r.kind === "volunteer" ? await shiftsCountingToward(r.id) : [];
  const lendingOff = r.kind === "return" && !(await partInUse("lending"));
  const back = `/staff/seasons/${season.id}`;
  return (
    <main className="wrap single">
      <PageHeader title={r.title} back={{ href: back, label: `Back to ${season.name}` }} lede={<>In {step.name}, {season.name}.</>}
        actions={can(ctx.effective, "Season.Progress.Read") ? <LinkButton variant="outlined" href={`/staff/seasons/progress/${r.id}`}>Who has done it</LinkButton> : undefined} />

      <section className="box" aria-labelledby="req-h"><h2 id="req-h">Settings</h2>
        <p>{describeRequirement(r)}{r.dueOn ? <> · Due <CalendarDate iso={r.dueOn} /></> : null}</p>
        {lendingOff && <Notice tone="info" live="none">{LENDING_OFF_WORDS}</Notice>}
        {r.question && !canChange && <p>{r.question.help && <>{r.question.help} </>}Choices: {r.question.choices.map((c) => c.label).join(", ")}.</p>}
        {canChange && (
          <>
            <p className="hint">The kind, and whether it is asked of each family or each student, are set when a requirement is added and stay as they are.</p>
            <RequirementForm kind={r.kind} reminders={!lendingOff} initial={{ title: r.title, required: r.required, amount: r.amount, amountUnit: r.amountUnit, dueOn: r.dueOn, question: r.question, returnOf: r.returnOf }} save={updateRequirementAction.bind(null, r.id)} />
          </>
        )}
      </section>

      {r.kind === "payment" && payments === "byHand" && (
        <section className="box" aria-labelledby="owed-h"><h2 id="owed-h">Amount owed</h2>
          <p>{r.owedCents ? <>Families read &ldquo;{formatMoney(r.owedCents)} owed&rdquo; for {each} until staff mark it paid on its progress page.</>
            : <>No amount is set, so families read &ldquo;Not paid yet&rdquo; until staff mark it paid on its progress page.</>}</p>
          {canChange && <OwedForm initial={r.owedCents ? (r.owedCents / 100).toFixed(2) : ""} each={each} save={setOwedAction.bind(null, r.id)} />}
        </section>
      )}

      {r.kind === "payment" && payments === "none" && (
        <section className="box" aria-labelledby="owed-h"><h2 id="owed-h">Paid by</h2>
          <Notice tone="info" live="none">{NOT_TRACKED_WORDS}. Families don&apos;t see it, and it counts toward no step.</Notice>
        </section>
      )}

      {paidBy}

      {r.kind === "form" && <FormTemplateBox requirementId={r.id} appliesTo={r.appliesTo} canChange={canChange} />}

      <section className="box" aria-labelledby="cover-h"><h2 id="cover-h">Who it is asked of</h2>
        <p>{r.covers === "everyone" ? `Everyone: every ${r.appliesTo === "family" ? "family" : "student"} on the roster.`
          : r.covers === "groups" ? (on.length ? `${groupsWords(on)}: ${askedNow.length} ${askedNow.length === 1 ? (r.appliesTo === "family" ? "family" : "student") : noun}.` : "No group.")
          : `A chosen list: ${askedNow.length} of the ${noun} on the roster.`}</p>
        {r.covers !== "everyone" && families.length > 0 && askedNow.length === 0 && <Notice tone="warning" live="none">{canChange ? NOBODY_WORDS : NOBODY_SEEN_WORDS}</Notice>}
        {r.covers === "chosen" && (
          <ul className="lines">{candidates.filter((c) => chosen.has(String(c.id))).map((c) => (
            <li key={String(c.id)}><div><span className="what">{c.name}</span>{r.appliesTo === "student" && <span className="when">{c.familyName}</span>}</div></li>))}</ul>
        )}
        {canChange && (
          <div className="row-actions"><Drawer param="coverage" label="Change who it is asked of">
            <CoverageForm covers={r.covers} chosen={r.covers === "chosen" ? askedNow : []} noun={noun} everyone={candidates.length}
              groups={offered} on={on.map((g) => g.id)} mayAddGroup={mayKeepGroups}
              candidates={candidates.map((c) => ({ id: String(c.id), label: r.appliesTo === "student" ? `${c.name} (${c.familyName})` : c.name }))}
              save={setCoverageAction.bind(null, r.id, rosterTag)} />
          </Drawer></div>)}
      </section>

      {r.kind === "volunteer" && (
        <section className="box" aria-labelledby="shifts-h"><h2 id="shifts-h">Shifts that count toward it</h2>
          {shifts.length === 0 ? <p>No shift counts toward it yet. Choose it under &quot;Counts toward&quot; when you add or change a shift{seesVolunteer ? <> on the <Link href="/staff/volunteer">Volunteer</Link> page</> : ""}.</p> : (
            <ul className="lines">{shifts.map((x, i) => (
              <li key={i}><div>
                {seesVolunteer ? <Link className="what" href={`/staff/volunteer/${x.eventId}`}>{x.eventName}</Link> : <span className="what">{x.eventName}</span>}
                <span className="when">{dateWords(x.onDate)}, {shiftTimeWords(x.startsAt, x.endsAt)}{x.cancelled ? " · Cancelled" : ""}</span>
              </div></li>))}</ul>
          )}
          <p className="hint">A shift counts {r.amountUnit === "hours" ? "its length in hours" : "as one shift"} once the person on it checks in with the shift&apos;s code, or staff add the check-in under Volunteer credit. Until then the family sees it as signed up for.</p>
        </section>
      )}

      {buyout}

      {canChange && place.of > 1 && (
        <section className="box" aria-labelledby="order-h"><h2 id="order-h">Order</h2>
          <p>{place.index + 1} of the {place.of} requirements in {step.name}. Families read them in this order.</p>
          <div className="row-actions">
            {place.index > 0 && <OneButton label="Move earlier" pendingLabel="Moving…" act={moveRequirementAction.bind(null, r.id, "earlier")} />}
            {place.index < place.of - 1 && <OneButton label="Move later" pendingLabel="Moving…" act={moveRequirementAction.bind(null, r.id, "later")} />}
          </div>
        </section>
      )}

      {canChange && (
        <section className="box" aria-labelledby="remove-h"><h2 id="remove-h">Remove</h2>
          {recorded > 0
            ? <p>It has {r.kind === "payment" ? (recorded === 1 ? "a payment mark or waiver" : `${recorded} payment marks and waivers`) : recorded === 1 ? "a tick or waiver" : `${recorded} ticks and waivers`}, so it can&apos;t be removed. Clear them on its progress page first, or make it optional.</p>
            : answered > 0
            ? <p>{answered === 1 ? `A ${r.appliesTo} has` : `${answered} ${noun} have`} answered it, so it can&apos;t be removed. Make it optional instead.</p>
            : billed > 0
            ? <p>{billed === 1 ? "A bill is" : `${billed} bills are`} on record for it, so it can&apos;t be removed. Make it optional instead.</p>
            : <><p>Nothing is recorded against this requirement yet, so it can be removed.</p>
                <OneButton label="Remove this requirement" pendingLabel="Removing…" act={removeRequirementAction.bind(null, r.id)} goTo={back} /></>}
        </section>
      )}
    </main>
  );
}
