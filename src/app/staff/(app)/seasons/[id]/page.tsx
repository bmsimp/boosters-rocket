import Link from "next/link";
import { notFound } from "next/navigation";
import { requireStaffPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { isUuid } from "@/lib/seasons/ids";
import { KIND_LABELS, KIND_RULES, LENDING_OFF_WORDS, REQUIREMENT_KINDS } from "@/lib/seasons/kinds";
import { NOT_TRACKED_WORDS, paymentTracking } from "@/lib/settings/payments";
import { accountingOn } from "@/plugins";
import { partsInUse } from "@/lib/settings/parts";
import { formatMoney } from "@/lib/cents";
import { stepsOutOfOrder } from "@/lib/seasons/progress";
import { describeRequirementAlone, getSeasonSetup, whySeasonIsKept } from "@/lib/seasons/setup";
import { coveredBy, loadSeasonFamilies, noStudentsToAsk } from "@/lib/seasons/subjects";
import { groupsOfRequirements } from "@/lib/groups/requirements";
import { NOBODY_SEEN_WORDS, NOBODY_WORDS, groupsWords } from "@/lib/groups/words";
import { CalendarDate } from "@/app/components/calendar-date";
import { DataTable } from "@/app/components/data-table";
import { Notice } from "@/app/components/notice";
import { Card, Drawer, LinkButton, PageHeader } from "@/app/components/ui";
import { StateWords } from "@/app/components/state-words";
import { DeleteSeason, OneButton, RequirementForm, StepForm, TextAction, type KindChoice } from "../forms";
import {
  addRequirementAction, addStepAction, clearCurrentSeasonAction, deleteSeasonAction, moveStepAction, removeStepAction, renameSeasonAction, setCurrentSeasonAction, updateStepAction,
} from "../actions";

export const metadata = { title: "Season" };
export const dynamic = "force-dynamic";

/** A step's dates in words; nothing when it has none. */
function StepDates({ startsOn, endsOn }: { startsOn: string | null; endsOn: string | null }) {
  if (startsOn && endsOn) return <span className="when"><CalendarDate iso={startsOn} /> to <CalendarDate iso={endsOn} /></span>;
  if (startsOn) return <span className="when">Starts <CalendarDate iso={startsOn} /></span>;
  if (endsOn) return <span className="when">Ends <CalendarDate iso={endsOn} /></span>;
  return <span className="when">No dates</span>;
}

export default async function SeasonPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireStaffPage("Season.Steps.Read");
  const { id } = await params;
  const season = isUuid(id) ? await getSeasonSetup(id) : null;
  if (!season) notFound();
  const canChange = can(ctx.effective, "Season.Steps.ReadWrite"), seesProgress = can(ctx.effective, "Season.Progress.Read");
  // While the club doesn't track payments, no payment requirement can be added (stage 5's slice P5b).
  // While forms or volunteering is coming soon (src/lib/settings/parts.ts), its kind can't be chosen for a new one either.
  const [{ kind: payments }, parts] = await Promise.all([paymentTracking(), partsInUse()]);
  // A payment met by a product of the books chosen on its page (the slot `seasons.requirementBoxes`): the books' name, or null.
  const on = await accountingOn();
  const productOf = on?.slots["seasons.requirementBoxes"] && payments === "books" ? on.nouns?.books ?? on.name : null;
  // A club whose members are their own families, with no student in the portal, is offered only requirements for each family: one for each student would be asked of nobody.
  // Bringing back lent items is asked of each student, and isn't there at all while lending is off.
  const perStudent = canChange ? !(await noStudentsToAsk()) : true;
  const kinds: KindChoice[] = REQUIREMENT_KINDS.filter((k) => k !== "return" || (parts.lending && perStudent)).map((k) => (k === "payment" && payments === "none"
    ? { value: k, label: KIND_LABELS[k], available: false, why: "payments aren't tracked" }
    : (k === "form" && !parts.forms) || (k === "volunteer" && !parts.volunteering)
      ? { value: k, label: KIND_LABELS[k], available: false, why: "set to coming soon in Settings" }
      : { value: k, label: KIND_LABELS[k], available: KIND_RULES[k] !== null }));
  const dated = season.steps.some((s) => s.startsOn !== null || s.endsOn !== null);
  // The current step follows the order of the steps, so one dated out of turn is passed over: staff are told which.
  const outOfOrder = stepsOutOfOrder(season.steps).map((i) => season.steps[i]!.name);
  // Said in place of the button, so nobody confirms a delete that would be refused.
  const kept = canChange ? await whySeasonIsKept(season) : null;
  // One asked of a list or of groups may be asked of nobody now: its row says so. With no family at all, every one is.
  const some = season.steps.flatMap((s) => s.requirements).filter((r) => r.covers !== "everyone");
  const [groupsOn, families] = await Promise.all([groupsOfRequirements(some.map((r) => r.id)), some.length ? loadSeasonFamilies() : []]);
  const asks = new Map(some.map((r) => [r.id, coveredBy(r, families).length]));
  const askedOf = (r: (typeof some)[number]) => {
    if (r.covers === "everyone") return "Everyone";
    if (families.length > 0 && asks.get(r.id) === 0) return <StateWords state="todo" words={canChange ? NOBODY_WORDS : NOBODY_SEEN_WORDS} />;
    const n = asks.get(r.id) ?? 0, noun = r.appliesTo === "family" ? (n === 1 ? "family" : "families") : n === 1 ? "student" : "students";
    return r.covers === "chosen" ? `A chosen list of ${r.coveredIds.length}` : `${groupsWords(groupsOn.get(r.id) ?? []) || "No group"}: ${n} ${noun}`;
  };
  return (
    <main className="wrap single">
      <PageHeader title={season.name} back={{ href: "/staff/seasons", label: "Back to Seasons" }}
        lede={season.isCurrent ? "The current season: parents see it on their Home page." : "Not the current season: parents don't see it."}
        actions={seesProgress ? <LinkButton variant="outlined" href={`/staff/seasons/progress?season=${season.id}`}>See who has done what</LinkButton> : undefined} />

      {canChange && (
        <section className="box" aria-labelledby="season-h"><h2 id="season-h">This season</h2>
          <TextAction field="Season name" label="Rename" pendingLabel="Renaming…" initial={season.name} maxLength={60} act={renameSeasonAction.bind(null, season.id)} />
          <div className="box-foot">
            {season.isCurrent
              ? <OneButton label="Stop showing this season to parents" pendingLabel="Saving…" act={clearCurrentSeasonAction} />
              : <OneButton label="Make this the current season" pendingLabel="Saving…" act={setCurrentSeasonAction.bind(null, season.id)} primary />}
          </div>
        </section>
      )}

      <section className="box" aria-labelledby="how-h"><h2 id="how-h">Which step is the current one</h2>
        <p>{dated
          ? "By date: the first step that hasn't ended."
          : "No step has a date, so each family is on the first step that not everyone in it has finished. Give any step a date and the whole club moves through the steps by date instead."}</p>
        {dated && <p className="hint">A step ends when its end date passes or, with none, when a later step starts or ends, so a step after one with no end date needs a start date. Dates follow the club&apos;s time zone, set under Club.</p>}
        {outOfOrder.length > 0 && (
          <Notice tone="warning">
            The dates are out of order: {outOfOrder.length === 1 ? <>{outOfOrder[0]} starts or ends</> : <>{outOfOrder.join(", ")} each start or end</>} before an earlier step.
            {" "}A step dated out of turn is skipped and never becomes the current one. Change the dates, or move the step.
          </Notice>
        )}
      </section>

      {season.steps.length === 0 && <section className="box" aria-labelledby="none-h"><h2 id="none-h">No steps yet</h2><p>Add the first step below.</p></section>}

      {season.steps.map((step, i) => (
        <section className="box" key={step.id} aria-labelledby={`step-${step.id}`}>
          <h2 id={`step-${step.id}`}>{i + 1}. {step.name}</h2>
          <p><StepDates startsOn={step.startsOn} endsOn={step.endsOn} /></p>
          {step.requirements.length === 0 ? <p>Nothing is asked in this step yet, so everyone has finished it.</p> : (
            <DataTable caption={`What ${step.name} asks for`} captionHidden rows={step.requirements} rowKey={(r) => r.id} columns={[
              { key: "requirement", header: "Requirement", rowHeader: true, cell: (r) => (
                <>
                  <Link href={`/staff/seasons/${season.id}/requirements/${r.id}`}>{r.title}</Link>
                  <span className="when">{describeRequirementAlone(r)}</span>
                  {/* A payment is met by invoices carrying its item: until one is chosen on its page, nothing can meet it. */}
                  {r.kind === "payment" && productOf !== null && r.itemQboId === null && <span className="when"><StateWords state="todo" words={`No ${productOf} product or service chosen yet`} /></span>}
                  {r.kind === "payment" && payments === "none" && <span className="when">{NOT_TRACKED_WORDS}</span>}
                  {r.kind === "return" && !parts.lending && <span className="when">{LENDING_OFF_WORDS}</span>}
                  {r.kind === "payment" && payments === "byHand" && r.owedCents ? <span className="when">{formatMoney(r.owedCents)} owed by {r.appliesTo === "family" ? "each family" : "each student"}</span> : null}
                </>) },
              { key: "asked", header: "Asked of", cell: (r) => (
                <>{r.appliesTo === "family" ? "Each family" : "Each student"}{" "}
                  <span className="when">{askedOf(r)}</span></>) },
              { key: "due", header: "Due", cell: (r) => (r.dueOn ? <CalendarDate iso={r.dueOn} /> : "No due date") },
              ...(seesProgress ? [{ key: "who", header: "Who has done it", cell: (r: (typeof step.requirements)[number]) => (
                <LinkButton variant="outlined" size="sm" href={`/staff/seasons/progress/${r.id}`}>See who<span className="visually-hidden"> has done it: {r.title}</span></LinkButton>) }] : []),
            ]} />
          )}
          {canChange && (
            <>
              <div className="row-actions">
                <Drawer param="add-requirement" value={step.id} label={`Add a requirement to ${step.name}`}>
                  <RequirementForm kinds={kinds} perStudent={perStudent} add={addRequirementAction.bind(null, step.id)} />
                </Drawer>
                <Drawer param="step" value={step.id} label={`Change or remove ${step.name}`}>
                  <StepForm initial={{ name: step.name, startsOn: step.startsOn, endsOn: step.endsOn }} save={updateStepAction.bind(null, step.id)} />
                  <div className="row-actions">
                    {i > 0 && <OneButton label="Move earlier" pendingLabel="Moving…" act={moveStepAction.bind(null, step.id, "earlier")} />}
                    {i < season.steps.length - 1 && <OneButton label="Move later" pendingLabel="Moving…" act={moveStepAction.bind(null, step.id, "later")} />}
                    <OneButton label="Remove this step" pendingLabel="Removing…" act={removeStepAction.bind(null, step.id)} />
                  </div>
                </Drawer>
              </div>
            </>
          )}
        </section>
      ))}

      {canChange && (
        <section className="box" aria-labelledby="add-step-h"><h2 id="add-step-h">Add a step</h2>
          <TextAction field="Step name" label="Add step" pendingLabel="Adding…" maxLength={60} act={addStepAction.bind(null, season.id)} />
        </section>
      )}

      {canChange && (
        <Card title="Delete" titleId="delete-h">
          {kept !== null ? <p>{kept}</p> : (
            <><p>Nothing is recorded in this season yet, so it can be deleted.</p>
              <DeleteSeason name={season.name} act={deleteSeasonAction.bind(null, season.id)} /></>
          )}
        </Card>
      )}
    </main>
  );
}
