import Link from "next/link";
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
import { BulkResults, BulkSelect, Card, Drawer, Select } from "@/app/components/ui";
import { formatMoney } from "@/lib/cents";
import { NOT_TRACKED_WORDS } from "@/lib/settings/payments";
import { DownloadListButton } from "@/app/staff/(app)/download-list-button";
import { familyProgressPage } from "@/app/staff/(app)/family-pages";
import { AnswerForForm, OneButton, TextAction } from "../../forms";
import { answerForAction, removeWaiverAction, setTicksAction, waiveAction } from "../../actions";
import { MarkManyPaid, MarkPaidForm, UndoPayment } from "../../paid-forms";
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
  const { requirement: r, step, season, rows, left, counts, ticked, rosterTag, payments, today, answers } = progress;
  const canChange = can(ctx.effective, "Season.Progress.ReadWrite");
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
  const answerDrawer = (id: string, name: string, answer: LeftRow["answer"]) => answers && (
    <Drawer param="answer" value={id} size="sm" label={<>{answer ? "Change this answer" : "Answer for them"}<span className="visually-hidden">: {name}</span></>}
      title={answer ? `Change the answer for ${name}` : `Answer for ${name}`} description={`${r.title}. The family reads that the club chose it.`}>
      <AnswerForForm who={id} choices={r.question!.choices} seen={answer?.choiceId ?? null} save={answerForAction.bind(null, r.id, rosterTag, id)} />
    </Drawer>);
  // "Everyone shown" is the list as it is filtered now; someone already as asked is left alone.
  const shownIds = shown.map((row) => String(row.id)), anyUnticked = shown.some((row) => !row.metAt), anyTicked = shown.some((row) => row.metAt);
  const noun = r.appliesTo === "family" ? "families" : "students";
  // Payments by hand (stage 5's slice P5b): Mark paid while the club tracks them so; a mark is undone whatever it tracks.
  const byHand = canChange && payments === "byHand", untracked = payments === "none";
  const owed = r.owedCents ? (r.owedCents / 100).toFixed(2) : "";
  const unmarked = shown.filter((row) => !row.paid && !row.metAt);
  const table = shown.length > 0 && <DataTable caption={typed ? `Matching "${typed}"` : `Every ${r.appliesTo === "family" ? "family" : "student"} it is asked of`} captionHidden
          className="progress-rows" rows={shown} rowKey={(row) => String(row.id)} select={byHand && unmarked.length > 0 ? { label: (row) => row.name, when: (row) => !row.paid && !row.metAt } : undefined} columns={[
            { key: "name", header: r.appliesTo === "family" ? "Family" : "Student", rowHeader: true, cell: (row) => row.name },
            ...(r.appliesTo === "student" ? [{ key: "family", header: "Family", cell: (row: ProgressRow) => row.familyName }] : []),
            { key: "state", header: "Where it stands", cell: (row) => <Standing row={row} /> },
            ...(answers ? [{ key: "answer", header: "Answer", cell: (row: ProgressRow) => <AnswerWords answer={row.answer} /> }] : []),
            // The family's app record is the address (family-pages.ts); its name is only the link's words.
            { key: "page", header: "The family's page", cell: (row) => <Link href={familyProgressPage(row.familyId, season.id)}>Everything asked of {row.familyName}</Link> },
            ...(canChange ? [{ key: "do", header: "What you can do", quiet: true, cell: (row: ProgressRow) => (
              <div className="row-actions">
                {answerDrawer(String(row.id), row.name, row.answer)}
                {ticked && (row.metAt
                  ? <OneButton label="Untick" pendingLabel="Unticking…" act={setTicksAction.bind(null, r.id, rosterTag, [String(row.id)], false)} />
                  : <OneButton label="Tick" pendingLabel="Ticking…" act={setTicksAction.bind(null, r.id, rosterTag, [String(row.id)], true)} />)}
                {r.kind === "payment" && (row.paid
                  ? <UndoPayment name={row.name} act={unmarkPaidAction.bind(null, r.id, rosterTag, String(row.id))} />
                  : byHand && !row.metAt && <Drawer param="mark" value={String(row.id)} label={`Mark ${row.name} paid`} size="sm"
                      description={`${r.title}${r.owedCents ? `, ${formatMoney(r.owedCents)} owed` : ""}. The family sees it as paid at once.`}>
                      <MarkPaidForm name={row.name} amount={owed} today={today} act={markPaidAction.bind(null, r.id, rosterTag, String(row.id))} />
                    </Drawer>)}
                {untracked ? null : row.waivedAt
                  ? <OneButton label="Remove waiver" pendingLabel="Removing…" act={removeWaiverAction.bind(null, r.id, rosterTag, String(row.id))} />
                  : <Drawer param="waive" value={String(row.id)} label={`Waive for ${row.name}`} size="sm"
                      description="The family reads only “Waived”, never your reason.">
                      <TextAction field="Why? (kept in the audit log; the family doesn't see it)" label="Waive" pendingLabel="Waiving…" maxLength={500} multiline act={waiveAction.bind(null, r.id, rosterTag, String(row.id))} />
                    </Drawer>}
              </div>) } satisfies Column<ProgressRow>] : []),
          ]} />;
  return (
    <main className="wrap single"><Wrapped bulk={byHand}>
      <h1 className="page-title">{r.title}</h1>
      <p className="lede">In {step.name}, {season.name}. {describeRequirement(r)}{r.dueOn ? <> · Due <CalendarDate iso={r.dueOn} /></> : null}. <Link href={`/staff/seasons/progress?season=${season.id}`}>Back to {season.name}</Link>
        {can(ctx.effective, "Season.Steps.Read") && <> · <Link href={`/staff/seasons/${season.id}/requirements/${r.id}`}>Settings</Link></>}</p>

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
          ? <Notice tone="info" live="none">{NOT_TRACKED_WORDS}. Families don&apos;t see it, and it counts toward no step.</Notice>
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
              actions={<MarkManyPaid rows={unmarked.map((row) => ({ id: String(row.id), name: row.name }))} noun={{ one: r.appliesTo, many: noun }} amount={owed} today={today}
                act={markManyPaidAction.bind(null, r.id, rosterTag)} />}>{table}</BulkSelect>
          : table)}
      </section>

      {left.length > 0 && (
        <section className="box" aria-labelledby="left-h"><h2 id="left-h">No longer asked</h2>
          <p>{r.kind === "payment" ? "Marks and waivers" : answers ? "Answers and waivers" : "Ticks and waivers"} recorded for someone who has left the roster, or whom the chosen list no longer names. They are kept, and families don&apos;t see them.</p>
          <DataTable caption={`${answers ? "Answers" : "Ticks"} and waivers kept for someone no longer asked`} captionHidden rows={left} rowKey={(row) => String(row.subjectId)} columns={[
            { key: "name", header: "Who", rowHeader: true, cell: (row) => recordNameWords(row.name, row.kind) },
            { key: "recorded", header: "Recorded", cell: (row) => (
              <>{row.answer && <span className="t-line"><AnswerWords answer={row.answer} /></span>}
                {row.paid ? <MarkWords mark={row.paid} /> : row.metAt && <span className="t-line">Ticked <LocalTime iso={row.metAt} /></span>}
                {row.waivedAt && <span className="t-line">Waived <LocalTime iso={row.waivedAt} />: {row.waivedReason}</span>}</>) },
            ...(canChange ? [{ key: "do", header: "What you can do", quiet: true, cell: (row: (typeof left)[number]) => (
              <div className="row-actions">
                {row.answer && answerDrawer(String(row.subjectId), recordNameWords(row.name, row.kind), row.answer)}
                {row.paid ? <UndoPayment name={recordNameWords(row.name, row.kind)} act={unmarkPaidAction.bind(null, r.id, rosterTag, String(row.subjectId))} />
                  : row.metAt && <OneButton label="Untick" pendingLabel="Unticking…" act={setTicksAction.bind(null, r.id, rosterTag, [String(row.subjectId)], false)} />}
                {row.waivedAt && <OneButton label="Remove waiver" pendingLabel="Removing…" act={removeWaiverAction.bind(null, r.id, rosterTag, String(row.subjectId))} />}
              </div>) }] : []),
          ]} />
        </section>
      )}
    </Wrapped></main>
  );
}
