import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { requireStaffPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { isUuid } from "@/lib/seasons/ids";
import { describeRequirement } from "@/lib/seasons/setup";
import { choiceAsked, choiceOf, loadRequirementProgress, type LeftRow, type ProgressRow } from "@/lib/seasons/staff-progress";
import { recordNameWords } from "@/lib/families/words";
import { CalendarDate } from "@/app/components/calendar-date";
import { LocalTime } from "@/app/components/local-time";
import { StateWords } from "@/app/components/state-words";
import { DataTable, type Column } from "@/app/components/data-table";
import { Notice } from "@/app/components/notice";
import { BulkResults, BulkSelect, Card, Drawer, LinkButton, PageHeader, Select } from "@/app/components/ui";
import { formatMoney } from "@/lib/cents";
import { beingPaidWords, paidCentsOf } from "@/lib/dues/on-lines";
import { LENDING_OFF_WORDS } from "@/lib/seasons/kinds";
import { NOT_TRACKED_WORDS } from "@/lib/settings/payments";
import { accountingOn } from "@/plugins";
import { DownloadListButton } from "@/app/staff/(app)/download-list-button";
import { familyProgressPage } from "@/app/staff/(app)/family-pages";
import { AnswerForForm, OneButton, TextAction } from "../../forms";
import { answerForAction, removeWaiverAction, setTicksAction, waiveAction } from "../../actions";
import { MarkManyPaid, MarkPaidForm } from "../../paid-forms";
import { putBackAction } from "../../../fundraising/actions";
import { RowMenu, type RowEntry } from "@/app/components/row-menu";
import { PageAnswer } from "@/app/components/page-answer";
import { markManyPaidAction, markPaidAction, unmarkPaidAction } from "../../paid-actions";

export const metadata = { title: "Requirement progress" };
export const dynamic = "force-dynamic";

/** The page in BulkResults while it offers Mark paid for many (its answers outlive the rows), else as it is. */
const Wrapped = ({ bulk, children }: { bulk: boolean; children: ReactNode }) => (bulk ? <BulkResults>{children}</BulkResults> : <>{children}</>);

/** A payment's mark made by hand, for staff: the amount, the date, who marked it, and the staff note. Text only. */
function MarkWords({ mark }: { mark: NonNullable<ProgressRow["paid"]> }) {
  return (
    <>
      <span className="when">Marked paid{mark.cents !== null ? ` ${formatMoney(mark.cents)}` : ""}{mark.on ? <> on <CalendarDate iso={mark.on} /></> : null}{mark.by ? ` by ${mark.by}` : ""}</span>
      {mark.note && <span className="when">Note for staff: {mark.note}</span>}
    </>
  );
}

/** What was paid online on a payment, one line each: on which service and when, and what of it was given back. */
const PaidOnlineWords = ({ paid }: { paid: LeftRow["online"] }) => paid.map((p) => (
  <span key={p.id} className="when">Paid {formatMoney(p.cents)} on {p.service}, <LocalTime iso={p.at} dateOnly />{p.refundedCents > 0 && `, ${formatMoney(p.refundedCents)} refunded`}</span>
));

/** What was paid online on a payment, and one under way. */
const OnlineWords = ({ online }: { online: ProgressRow["online"] }) => online && (
  <>
    <PaidOnlineWords paid={online.paid} />
    {online.underWay && <span className="when">{beingPaidWords(online.underWay)}</span>}
  </>
);

/** Put it back, for each use of fundraising credit on a payment: where the amount goes, and what is owed again. */
const putBacks = (name: string, credit: ProgressRow["credit"]): RowEntry[] => credit.map((u) => ({
  key: `back-${u.id}`, label: `Put back ${formatMoney(u.cents)} of credit`, danger: true, onPage: true, act: putBackAction.bind(null, u.id, u.stamp),
  ask: { title: `Put back ${formatMoney(u.cents)} of credit?`, confirmLabel: "Put it back", cancelLabel: "Leave it", busyLabel: "Putting it back…",
    consequence: `${formatMoney(u.cents)} goes back to the balance of ${u.familyName}.${u.thenOwedCents !== null ? ` ${name} will owe ${formatMoney(u.thenOwedCents)}.` : ""}` },
}));

/** What a payment's No longer asked list holds, in words: credit and online payments only when someone on it has them. */
function keptWords(left: LeftRow[]): string {
  const kinds = ["Marks", "waivers", ...(left.some((row) => row.credit.length > 0) ? ["fundraising credit"] : []), ...(left.some((row) => row.online.length > 0) ? ["online payments"] : [])];
  return `${kinds.slice(0, -1).join(", ")} and ${kinds.at(-1)}`;
}

/** An answer to a question, for staff: the choice in its words of now, and who gave it when a parent didn't. */
const AnswerWords = ({ answer }: { answer: ProgressRow["answer"] }) => answer && (
  <>{answer.words}{answer.byClub && <span className="when">Given by the club{answer.byStaff ? ` (${answer.byStaff})` : ""}</span>}</>
);

/** How one family or student stands, in words: the state first, then when and by whom. Names and reasons are text only. */
function Standing({ row }: { row: ProgressRow }) {
  return (
    <>
      <StateWords state={row.state} words={row.words} />
      {row.paid ? <MarkWords mark={row.paid} /> : row.metAt && <span className="when">Ticked <LocalTime iso={row.metAt} />{row.metBy ? ` by ${row.metBy}` : ""}</span>}
      <OnlineWords online={row.online} />
      {row.waivedAt && <span className="when">Waived <LocalTime iso={row.waivedAt} />{row.waivedBy ? ` by ${row.waivedBy}` : ""}: {row.waivedReason}</span>}
    </>
  );
}

export default async function RequirementProgressPage({ params, searchParams }: {
  params: Promise<{ requirementId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await requireStaffPage("Season.Progress.Read");
  const [{ requirementId }, sp] = await Promise.all([params, searchParams]);
  const progress = isUuid(requirementId) ? await loadRequirementProgress(requirementId, can(ctx.effective, "Finance.Balance.Read") ? "all" : "none") : null;
  if (!progress) notFound();
  const { requirement: r, step, season, rows, left, counts, ticked, rosterTag, payments, lendingOff, today, answers } = progress;
  const canChange = can(ctx.effective, "Season.Progress.ReadWrite"), canPutBack = can(ctx.effective, "Finance.Credit.ReadWrite");
  const typed = (typeof sp.q === "string" ? sp.q : "").trim().slice(0, 100);
  const q = typed.toLowerCase();
  // A plain substring of the name or the family's name: nothing typed is a pattern.
  // A question's list is also filtered by its answer: one of its choices, or "none"; anything else is every choice.
  const choice = choiceAsked(answers, sp.choice);
  const shown = rows.filter((row) => (!q || row.name.toLowerCase().includes(q) || row.familyName.toLowerCase().includes(q))
    // Someone whose answer is being given stays in the list, so the form's own answer isn't lost with their row.
    && (!choice || choiceOf(row) === choice || String(row.id) === sp.answer));
  const many = r.appliesTo === "family" ? "Families" : "Students";
  /** Answering for one of them, or changing their answer, in a Drawer: after the due date too, when only staff can. */
  const answerDrawer = (menuId: string, id: string, name: string, answer: LeftRow["answer"]) => answers && (
    <Drawer param="answer" value={id} trigger={false} returnFocusId={menuId} label="Answer for them"
      title={answer ? `Change the answer for ${name}` : `Answer for ${name}`} description={`${r.title}. The family reads that the club chose it.`}>
      <AnswerForForm who={id} choices={r.question!.choices} seen={answer?.choiceId ?? null} save={answerForAction.bind(null, r.id, rosterTag, id)} />
    </Drawer>);
  // "Everyone shown" is the list as it is filtered now; someone already as asked is left alone.
  const shownIds = shown.map((row) => String(row.id)), anyUnticked = shown.some((row) => !row.metAt), anyTicked = shown.some((row) => row.metAt);
  const noun = r.appliesTo === "family" ? "families" : "students";
  // Payments by hand (stage 5's slice P5b): Mark paid while the club tracks them so; a mark is undone whatever it tracks.
  const byHand = canChange && payments === "byHand", untracked = payments === "none" || lendingOff;
  const owed = r.owedCents ? (r.owedCents / 100).toFixed(2) : "";
  const hasOnline = (row: ProgressRow) => paidCentsOf(row.online) > 0 || Boolean(row.online?.underWay);
  // One amount fits all of these, so whoever has credit on it, or an online payment, is marked on their own.
  const onItsOwn = (row: ProgressRow) => row.credit.length > 0 || hasOnline(row);
  const mayMark = (row: ProgressRow) => !row.paid && !row.metAt && !onItsOwn(row);
  // Nothing left, or a payment that can't be closed now: Mark paid would be refused.
  const canMark = (row: ProgressRow) => byHand && !row.metAt && row.leftCents !== 0 && (!row.online?.underWay || row.online.underWay.how === "open");
  const unmarked = shown.filter(mayMark), leavesOut = { credit: shown.some((row) => !row.paid && row.credit.length > 0 && row.leftCents !== 0), online: shown.some((row) => !row.paid && hasOnline(row) && row.leftCents !== 0) };
  const owedNow = (row: ProgressRow) => row.leftCents ?? r.owedCents ?? 0;
  /** What the press does: the family sees it as paid, and an open payment is closed first, with all it is for. */
  const closing = (row: ProgressRow) => {
    const open = row.online?.underWay;
    const closes = open && `, and ${open.familyId === String(row.familyId) ? "their" : "another family's"} open payment on ${open.service} closes.${open.others.length > 0 ? ` It was also for ${open.others.join(" and ")}, which they can pay again.` : ""}`;
    return `The family sees it as paid at once${closes ?? "."}`;
  };
  // What a waiver leaves in the books: an invoice already made for them.
  const billed = r.kind === "payment" && payments === "books" && canChange && can(ctx.effective, "Finance.Balance.Read") ? await (await accountingOn())?.slots["seasons.waiveNotes"]?.(r.id) : undefined;
  // Money paid online has nothing to press here, so a list of it alone has no column for that.
  const leftOnline = left.some((row) => row.online.length > 0);
  const acts = canChange || (canPutBack && rows.some((row) => row.credit.length > 0));
  const undoPaid = (name: string, id: string, on: boolean): RowEntry => ({ key: "undo-paid", label: "Undo this payment", off: !on, act: unmarkPaidAction.bind(null, r.id, rosterTag, id),
    ask: { title: `Undo the payment for ${name}?`, busyLabel: "Undoing…", consequence: "The family sees it as owed again. The mark stays in the audit log." } });
  const untick = (id: string, on: boolean): RowEntry => ({ key: "untick", label: "Untick", off: !on, busy: "Unticking…", act: setTicksAction.bind(null, r.id, rosterTag, [id], false) });
  const unwaive = (id: string, on: boolean): RowEntry => ({ key: "unwaive", label: "Remove waiver", off: !on, busy: "Removing…", act: removeWaiverAction.bind(null, r.id, rosterTag, id) });
  /**
   * What staff can do on a row: Tick keeps its one place, in reach for going down a list, and the rest is in the row's
   * menu, the same entries in the same order on every row for this kind of requirement.
   */
  const presses = (row: ProgressRow) => {
    const id = String(row.id), menuId = `stands-${id}`, credit = canPutBack ? putBacks(row.name, row.credit) : [];
    const entries: RowEntry[] = [
      ...(canChange ? [
        ...(answers ? [{ key: "answer", label: row.answer ? "Change this answer" : "Answer for them", drawer: { param: "answer", value: id } }] : []),
        ...(ticked ? [untick(id, row.metAt !== null)] : []),
        ...(r.kind === "payment" ? [...(byHand ? [{ key: "mark", label: "Mark paid", off: Boolean(row.paid) || !canMark(row), drawer: { param: "mark", value: id } }] : []), undoPaid(row.name, id, Boolean(row.paid))] : []),
        ...(untracked ? [] : [{ key: "waive", label: "Waive", off: row.waivedAt !== null, drawer: { param: "waive", value: id } }, unwaive(id, row.waivedAt !== null)]),
      ] : []),
      ...credit,
    ];
    return (
      <div className="row-press">
        {canChange && ticked && !row.metAt && <OneButton label="Tick" context={row.name} pendingLabel="Ticking…" act={setTicksAction.bind(null, r.id, rosterTag, [id], true)} />}
        {entries.length > 0 && (
          <RowMenu id={menuId} label="Change where they stand" context={row.name} entries={entries}>
            {canChange && <>
              {answerDrawer(menuId, id, row.name, row.answer)}
              {r.kind === "payment" && !row.paid && canMark(row) && (
                <Drawer param="mark" value={id} trigger={false} returnFocusId={menuId} label={`Mark ${row.name} paid`}
                  description={`${r.title}${owedNow(row) > 0 ? `, ${formatMoney(owedNow(row))} ${row.leftCents === null ? "owed" : "left"}` : ""}. ${closing(row)}`}>
                  <MarkPaidForm name={row.name} amount={owedNow(row) > 0 ? (owedNow(row) / 100).toFixed(2) : owed} today={today} act={markPaidAction.bind(null, r.id, rosterTag, id, { creditCents: row.credit.reduce((n, c) => n + c.cents, 0), paidCents: paidCentsOf(row.online), closes: row.online?.underWay?.id ?? null })} />
                </Drawer>)}
              {!untracked && !row.waivedAt && (
                <Drawer param="waive" value={id} trigger={false} returnFocusId={menuId} label={`Waive for ${row.name}`} description="The family reads only “Waived”, never your reason.">
                  {billed?.has(id) && <Notice tone="warning" live="none">{billed.get(id)}</Notice>}
                  <TextAction field="Why? (kept in the audit log; the family doesn't see it)" label="Waive" pendingLabel="Waiving…" maxLength={500} multiline act={waiveAction.bind(null, r.id, rosterTag, id)} />
                </Drawer>)}
            </>}
          </RowMenu>
        )}
      </div>
    );
  };
  /** What is kept for someone no longer asked: each recorded thing taken off, or an answer changed. */
  const keptPresses = (row: LeftRow) => {
    const id = String(row.subjectId), menuId = `kept-${id}`, name = recordNameWords(row.name, row.kind);
    const entries: RowEntry[] = [
      ...(canChange ? [
        ...(answers ? [{ key: "answer", label: "Change this answer", off: !row.answer, drawer: { param: "answer", value: id } }] : []),
        ...(r.kind === "payment" ? [undoPaid(name, id, Boolean(row.paid))] : []),
        ...(left.some((l) => !l.paid && l.metAt) ? [untick(id, !row.paid && row.metAt !== null)] : []),
        unwaive(id, row.waivedAt !== null),
      ] : []),
      ...(canPutBack ? putBacks(name, row.credit) : []),
    ];
    return entries.some((e) => !e.off) && <RowMenu id={menuId} label="Change what is kept" context={name} entries={entries}>{canChange && row.answer && answerDrawer(menuId, id, name, row.answer)}</RowMenu>;
  };
  const table = shown.length > 0 && <DataTable caption={typed ? `Matching "${typed}"` : `Every ${r.appliesTo === "family" ? "family" : "student"} it is asked of`} captionHidden
          className="progress-rows" rows={shown} rowKey={(row) => String(row.id)} select={byHand && unmarked.length > 0 ? { label: (row) => row.name, when: mayMark } : undefined} columns={[
            { key: "name", header: r.appliesTo === "family" ? "Family" : "Student", rowHeader: true, cell: (row) => row.name },
            ...(r.appliesTo === "student" ? [{ key: "family", header: "Family", cell: (row: ProgressRow) => row.familyName }] : []),
            { key: "state", header: "Where it stands", cell: (row) => <Standing row={row} /> },
            ...(answers ? [{ key: "answer", header: "Answer", cell: (row: ProgressRow) => <AnswerWords answer={row.answer} /> }] : []),
            // The family's app record is the address (family-pages.ts); its name is only the link's words.
            { key: "page", header: "The family's page", cell: (row) => <LinkButton variant="outlined" size="sm" href={familyProgressPage(row.familyId, season.id)}>Everything asked of {row.familyName}</LinkButton> },
            ...(acts ? [{ key: "do", header: "What you can do", quiet: true, cell: presses } satisfies Column<ProgressRow>] : []),
          ]} />;
  return (
    <main className="wrap single"><Wrapped bulk={byHand}>
      <PageAnswer head={<PageHeader title={r.title} back={{ href: `/staff/seasons/progress?season=${season.id}`, label: `Back to ${season.name}` }}
        actions={can(ctx.effective, "Season.Steps.Read") ? <LinkButton variant="outlined" href={`/staff/seasons/${season.id}/requirements/${r.id}`}>Open this requirement’s settings</LinkButton> : undefined}
        lede={<>In {step.name}, {season.name}. {describeRequirement(r)}{r.dueOn ? <> · Due <CalendarDate iso={r.dueOn} /></> : null}.</>} />}>

      {answers && counts.asked > 0 && (
        <Card title="Answers" titleId="answers-h">
          <DataTable caption="How many chose each" captionHidden rows={[...answers.choices, { id: "none", label: "Not answered", count: answers.none }, ...(answers.waived > 0 ? [{ id: "waived", label: "Waived", count: answers.waived }] : [])]} rowKey={(c) => c.id} columns={[
            { key: "choice", header: "Choice", rowHeader: true, cell: (c) => c.label },
            { key: "count", header: many, numeric: true, cell: (c) => c.count },
          ]} />
        </Card>
      )}

      <section className="box" aria-labelledby="who-h"><h2 id="who-h">{answers ? `Every ${r.appliesTo}` : "Who has done it"}</h2>
        {untracked
          ? <Notice tone="info" live="none">{lendingOff ? LENDING_OFF_WORDS : <>{NOT_TRACKED_WORDS}. Families don&apos;t see it, and it counts toward no step.</>}</Notice>
          : <Notice tone={counts.asked > 0 && counts.todo === 0 ? "done" : "info"} live="none">{counts.asked === 0 ? `It is asked of no ${noun} on the roster right now.` : `${counts.done} of ${counts.asked} done${counts.waived ? `, ${counts.waived} waived` : ""}, ${counts.todo} still to do.`}</Notice>}
        {counts.asked > 0 && !untracked && (
          <form method="get" role="search" className="stack">
            <label className="field"><span>Find by name</span><input name="q" type="search" defaultValue={typed} autoComplete="off" /></label>
            {answers && (
              <Select id="choice" name="choice" label="Choice" defaultValue={choice}>
                <option value="">Every choice</option>
                {answers.choices.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                <option value="none">Not answered</option>
              </Select>
            )}
            <button className="btn btn-outlined">Find</button>
          </form>
        )}
        {shown.length > 0 && !untracked && (
          <div className="row-actions everyone-shown">
            {canChange && ticked && anyUnticked && <OneButton label={`Tick everyone shown (${shown.length})`} pendingLabel="Ticking…" act={setTicksAction.bind(null, r.id, rosterTag, shownIds, true)} />}
            {canChange && ticked && anyTicked && <OneButton label={`Untick everyone shown (${shown.length})`} pendingLabel="Unticking…" act={setTicksAction.bind(null, r.id, rosterTag, shownIds, false)} />}
            <DownloadListButton href={`/staff/seasons/progress/${r.id}/download`} find={typed} choice={choice} />
          </div>
        )}
        {counts.asked > 0 && shown.length === 0 && !untracked && <Notice tone="info">{typed ? <>Nobody matches &quot;{typed}&quot;{choice ? " with that choice" : ""}.</> : "Nobody has that choice."}</Notice>}
        {table && (byHand && unmarked.length > 0
          ? <BulkSelect pageIds={unmarked.map((row) => String(row.id))} noun={{ one: r.appliesTo, many: noun }}
              actions={<MarkManyPaid rows={unmarked.map((row) => ({ id: String(row.id), name: row.name }))} noun={{ one: r.appliesTo, many: noun }} amount={owed} today={today} leavesOut={leavesOut}
                act={markManyPaidAction.bind(null, r.id, rosterTag)} />}>{table}</BulkSelect>
          : table)}
      </section>

      {left.length > 0 && (
        <section className="box" aria-labelledby="left-h"><h2 id="left-h">No longer asked</h2>
          <p>{r.kind === "payment" ? keptWords(left) : answers ? "Answers and waivers" : "Ticks and waivers"} recorded for {leftOnline ? "someone this payment is no longer asked of" : "someone who has left the roster, or whom the chosen list no longer names"}. They are kept, and families don&apos;t see them{leftOnline && " on their Season page"}.</p>
          <DataTable caption={`${leftOnline ? keptWords(left) : `${answers ? "Answers" : "Ticks"} and waivers`} kept for someone no longer asked`} captionHidden rows={left} rowKey={(row) => String(row.subjectId)} columns={[
            { key: "name", header: "Who", rowHeader: true, cell: (row) => recordNameWords(row.name, row.kind) },
            { key: "recorded", header: "Recorded", cell: (row) => (
              <>{row.answer && <span className="t-line"><AnswerWords answer={row.answer} /></span>}
                {row.paid ? <MarkWords mark={row.paid} /> : row.metAt && <span className="t-line">Ticked <LocalTime iso={row.metAt} /></span>}
                {row.waivedAt && <span className="t-line">Waived <LocalTime iso={row.waivedAt} />: {row.waivedReason}</span>}
                {row.credit.length > 0 && <span className="t-line">{formatMoney(row.credit.reduce((n, u) => n + u.cents, 0))} fundraising credit</span>}
                <PaidOnlineWords paid={row.online} /></>) },
            ...((canChange && (!leftOnline || left.some((row) => row.metAt || row.waivedAt))) || (canPutBack && left.some((row) => row.credit.length > 0)) ? [{ key: "do", header: "What you can do", quiet: true, cell: keptPresses }] : []),
          ]} />
        </section>
      )}
      </PageAnswer>
    </Wrapped></main>
  );
}
