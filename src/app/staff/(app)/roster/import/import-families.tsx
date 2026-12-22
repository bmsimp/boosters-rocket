"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { ACTION_FAILED, safely } from "@/app/components/action-error";
import {
  ActionOutcome, BulkSelect, Button, Card, DataTable, Field, LinkButton, List, ListRow, Notice, PageHeader, useBulkSelection, type Column,
} from "@/app/components/ui";
import { familyPage } from "@/app/staff/(app)/family-pages";
import { FILE_COPY, FILE_MAX, GROUP_MAX, HEADINGS, ROWS_MAX, TEMPLATE_CSV } from "@/lib/families/import-file";
import type { Added, GroupAnswer, NotAdded, Review, ReviewFamily, ReviewGuardian } from "@/lib/families/import-review";

// Add families from a spreadsheet: choose the file, look it over, and the answer, one after the other at one address
// (design/mocks/getting-families-in/index.html, screens 1 to 3). The file stays here, in the browser: the check sends it
// and so does each group of the save. What it holds is drawn as text only.

type Checked = { ok: true; review: Review } | { ok: false; errors: string[] };
type Picked = { name: string; body: Blob };
type Outcome = { added: Added; notAdded: NotAdded[]; errors: string[] };
type View =
  | { at: "choose" }
  | { at: "review"; file: Picked; review: Review }
  | { at: "saving"; upTo: number; total: number }
  | { at: "done"; outcome: Outcome };

const BACK = { href: "/staff/roster", label: "Back to the roster" };
const TITLE = "Add families from a spreadsheet";
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const families = (n: number) => count(n, "family", "families");
const listed = (names: readonly string[]) => (names.length < 3 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);
/** Kept for the save's own answer: the file may have been saved in part, and choosing it again shows what is left. */
const STOPPED = "The portal stopped answering, so some families may not have been added. Choose the file again: families already added are left as they are.";

export function ImportFamilies({ check, save }: {
  check: (file: Blob) => Promise<Checked>;
  save: (file: Blob, pressId: string, seal: string, ids: string[]) => Promise<GroupAnswer>;
}) {
  const [view, setView] = useState<View>({ at: "choose" });
  const page = useRef<HTMLElement>(null);
  const first = useRef(true);
  // Whether the page is still open: an action's answer comes back to a page that was left, too.
  const open = useRef(true);
  useEffect(() => { open.current = true; return () => { open.current = false; }; }, []);
  // Each step takes the place of the one before it, and of the button that was pressed: its answer or its heading takes the focus.
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    const target = page.current?.querySelector<HTMLElement>("[data-step-focus]") ?? page.current?.querySelector<HTMLElement>("h1");
    if (!target) return;
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: "instant" });
  }, [view.at]);

  async function add(file: Picked, review: Review, ids: string[]) {
    const outcome: Outcome = { added: { families: 0, students: 0, guardians: 0 }, notAdded: [], errors: [] };
    for (let i = 0; i < ids.length && outcome.errors.length === 0; i += GROUP_MAX) {
      const group = ids.slice(i, i + GROUP_MAX);
      setView({ at: "saving", upTo: i + group.length, total: ids.length });
      const lost: GroupAnswer = { ok: false, errors: [STOPPED], added: { families: 0, students: 0, guardians: 0 }, notAdded: [] };
      // Only the press itself drops a page on its way: a link pressed since is let through, and ends the save after its group (below).
      const r = await safely(() => save(file.body, review.pressId, review.seal, group), lost, { press: i === 0 });
      if (!open.current) return;
      for (const k of ["families", "students", "guardians"] as const) outcome.added[k] += r.added[k];
      outcome.notAdded.push(...r.notAdded);
      if (!r.ok) outcome.errors = r.errors;
    }
    setView({ at: "done", outcome });
  }

  const again = () => setView({ at: "choose" });
  return (
    <main className="wrap single" ref={page}>
      {view.at === "choose" && <Choose check={check} onChecked={(file, review) => setView({ at: "review", file, review })} />}
      {view.at === "review" && <LookOver file={view.file} review={view.review} onAgain={again} onAdd={(ids) => { void add(view.file, view.review, ids); }} />}
      {view.at === "saving" && <>
        <PageHeader title={TITLE} />
        <Notice tone="info">Adding {view.upTo} of {families(view.total)}. Keep this page open until it&apos;s done.</Notice>
      </>}
      {view.at === "done" && <Answer outcome={view.outcome} onAgain={again} />}
    </main>
  );
}

const EXAMPLE = [
  ["Rivera Family", "Maya Rivera", "Alex Rivera", "alex@example.com", "Sam Rivera", "sam@example.com"],
  ["Rivera Family", "Leo Rivera", "", "", "", ""],
];
const EXAMPLE_COLUMNS: Column<string[]>[] = HEADINGS.map((header, i) => ({ key: header, header, rowHeader: i === 0, cell: (r) => r[i] }));

/** Screen 1: the template and the file. */
function Choose({ check, onChecked }: { check: (file: Blob) => Promise<Checked>; onChecked: (file: Picked, review: Review) => void }) {
  const [chosen, setChosen] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refused, setRefused] = useState<{ ok: false; errors: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const answer = useRef<HTMLDivElement>(null);
  useEffect(() => { if (refused) answer.current?.focus(); }, [refused]);

  async function send() {
    if (busy) return;
    setRefused(null);
    if (!chosen) { setError("Choose your file first."); return; }
    if (chosen.size > FILE_MAX) { setError(FILE_COPY.tooBig); return; }
    setBusy(true);
    // Read once and kept, so what is saved is what was looked over, whatever happens to the file meanwhile. Its name isn't sent.
    const body = await chosen.arrayBuffer().then((b) => new Blob([b]), () => null);
    const r = body === null ? { ok: false as const, errors: ["That file couldn't be read. Choose it again."] }
      : await safely(() => check(body), { ok: false as const, errors: [ACTION_FAILED] });
    setBusy(false);
    if (r.ok && body) onChecked({ name: chosen.name, body }, r.review);
    else if (!r.ok) setRefused(r);
  }

  return (
    <>
      <PageHeader back={BACK} title={TITLE} lede="Fill in the template, check it here, then add everyone at once." />
      <Card title="1. Fill in the template" titleId="template-h" description="Give every household its own family name."
        actions={<LinkButton plain variant="outlined" href={`data:text/csv;charset=utf-8,${encodeURIComponent(TEMPLATE_CSV)}`} download="families-template.csv">Download the template</LinkButton>}>
        <DataTable caption="One row for each student" columns={EXAMPLE_COLUMNS} rows={EXAMPLE} rowKey={(r) => r[1]!} />
      </Card>
      <Card title="2. Check your file" titleId="file-h" description="Nothing is added until you've looked it over.">
        <form className="stack" onSubmit={(e) => { e.preventDefault(); void send(); }}>
          <Field id="families-file" label="Your spreadsheet" hint={`A CSV file, up to ${ROWS_MAX} rows. In Excel, choose Save As, then CSV.`} error={error ?? undefined}>
            {(aria) => <input type="file" accept=".csv,text/csv" className="file-input" {...aria}
              onChange={(e) => { setChosen(e.currentTarget.files?.[0] ?? null); setError(null); setRefused(null); }} />}
          </Field>
          {refused && <ActionOutcome state={refused} ref={answer} />}
          <Button type="submit" size="lg" busy={busy}>{busy ? "Checking…" : "Check the file"}</Button>
        </form>
      </Card>
    </>
  );
}

const rowsWords = (rows: readonly number[]) => (rows.length === 1 ? `Row ${rows[0]}` : `Rows ${listed(rows.map(String))}`);

function GuardianLine({ g }: { g: ReviewGuardian }) {
  return (
    <div>
      {g.name}, {g.email}
      {g.known && <span className="when">In the portal as {g.known.name}{g.known.families.length > 0 && `, a guardian of ${listed(g.known.families)}`}</span>}
      {g.alsoIn.length > 0 && <span className="when">Also a guardian of {listed(g.alsoIn)} in this file</span>}
    </div>
  );
}

const COLUMNS: Column<ReviewFamily>[] = [
  { key: "family", header: "Family", rowHeader: true, cell: (f) => f.name },
  { key: "students", header: "Students", cell: (f) => <>{f.students.length > 0 ? f.students.join(", ") : "None"}
    {f.twice.length > 0 && <span className="when">{listed(f.twice)} {f.twice.length === 1 ? "is" : "are"} listed more than once, and added once</span>}</> },
  { key: "guardians", header: "Guardians", cell: (f) => (f.guardians.length > 0 ? f.guardians.map((g) => <GuardianLine key={g.email} g={g} />) : "None") },
];

const SELECT = { word: "Add", label: (f: ReviewFamily) => f.name };

/** Screen 2: the review, up to four parts, each left out when empty. */
function LookOver({ file, review: r, onAgain, onAdd }: { file: Picked; review: Review; onAgain: () => void; onAdd: (ids: string[]) => void }) {
  const toAdd = [...r.look, ...r.ready];
  const oneRow = new Set(r.problems.flatMap((p) => p.rows)).size === 1;
  const another = <Button variant="outlined" onClick={onAgain}>Choose another file</Button>;
  const left = (
    <>
      {r.ignored.length > 0 && <Notice tone="info">{r.ignored.length === 1 ? "This column isn't one the portal reads, so it was left out:" : "These columns aren't ones the portal reads, so they were left out:"} {r.ignored.join(", ")}.</Notice>}
      {r.problems.length > 0 && (
        <Card title="Rows to fix" titleId="fix-h" actions={another}
          description={`${r.leftOut > 1 ? `These ${r.leftOut} families are left out.` : r.leftOut === 1 ? "This family is left out." : oneRow ? "This row is left out." : "These rows are left out."} Fix ${r.leftOut === 1 || (r.leftOut === 0 && oneRow) ? "it" : "them"} in your spreadsheet and choose the file again.`}>
          <List label="Rows to fix">
            {r.problems.map((p, i) => <ListRow key={i} title={`${rowsWords(p.rows)}${p.family === null ? "" : `: ${p.family}`}`} meta={p.what} />)}
          </List>
        </Card>
      )}
    </>
  );
  return (
    <>
      <PageHeader back={BACK} title="Look over your file"
        lede={`${file.name}: ${families(r.counts.families)}, ${count(r.counts.students, "student", "students")} and ${count(r.counts.guardians, "guardian", "guardians")}.`} />
      {toAdd.length === 0 && left}
      {toAdd.length === 0 && <Notice tone="info">There&apos;s no new family to add from this file.{r.problems.length === 0 && <div className="box-foot">{another}</div>}</Notice>}
      {toAdd.length > 0 ? (
        <BulkSelect pageIds={toAdd.map((f) => f.id)} initial={r.ready.map((f) => f.id)} noun={{ one: "family", many: "families" }} actions={<><Welcomes review={r} /><AddButton onAdd={onAdd} /></>}>
          {/* Inside the selection too, so its bar is in view from the top of the page. */}
          {left}
          {r.look.length > 0 && (
            <Card title={r.look.length === 1 ? "Look at this one first" : "Look at these first"} titleId="look-h"
              description={r.look.length === 1 ? "Tick it if this is the same person. They will see this family too." : "Tick each one where it's the same person. They will see that family too."}>
              <DataTable caption={families(r.look.length)} columns={COLUMNS} rows={r.look} rowKey={(f) => f.id} select={SELECT} />
            </Card>
          )}
          {r.ready.length > 0 && (
            <Card title="Ready to add" titleId="ready-h">
              <DataTable caption={families(r.ready.length)} columns={COLUMNS} rows={r.ready} rowKey={(f) => f.id} select={SELECT} />
            </Card>
          )}
          <Already already={r.already} />
        </BulkSelect>
      ) : <Already already={r.already} />}
    </>
  );
}

function Already({ already }: { already: Review["already"] }) {
  if (already.length === 0) return null;
  return (
    <Card title="Already in the portal" titleId="already-h">
      <List label="Already in the portal">
        {already.map((f) => <ListRow key={String(f.id)} title={<Link className="link-line" href={familyPage(f.id)}>{f.name}</Link>}
          meta={f.noGuardians ? "Left as it is. It has no guardians yet." : "Left as it is."} />)}
      </List>
    </Card>
  );
}

/** The ticked families, in the review's order. */
function useTicked(rows: readonly ReviewFamily[]): ReviewFamily[] {
  const { selection } = useBulkSelection();
  return rows.filter((f) => selection.ids.has(f.id));
}

/** Beside the button, on the bar and in the phone's sheet: who the press will email, by what is ticked now: each person once, however many of the families they are in. */
function Welcomes({ review: r }: { review: Review }) {
  const people = new Set(useTicked([...r.look, ...r.ready]).flatMap((f) => f.guardians.filter((g) => g.welcome).map((g) => g.email))).size;
  let words: ReactNode = "Welcome emails are off, so nobody is emailed.";
  if (r.welcomesOn) words = people === 0 ? "Welcome emails are on, but nobody ticked here needs one." : `Welcome emails are on: ${count(people, "person", "people")} will get a link to set up their sign-in.`;
  return <p className="bulk-note">{words}</p>;
}

function AddButton({ onAdd }: { onAdd: (ids: string[]) => void }) {
  const { selection, pageIds, count: n } = useBulkSelection();
  return <Button onClick={() => onAdd(pageIds.filter((id) => selection.ids.has(id)))}>Add {families(n)}</Button>;
}

/** Screen 3: what was added, and each guardian who wasn't. */
function Answer({ outcome: { added, notAdded, errors }, onAgain }: { outcome: Outcome; onAgain: () => void }) {
  return (
    <>
      <PageHeader back={BACK} title={TITLE} />
      <div data-step-focus>
        {added.families > 0 && <Notice tone="done">Added {families(added.families)}, with {count(added.students, "student", "students")} and {count(added.guardians, "guardian", "guardians")}.</Notice>}
        {errors.length > 0 && <Notice tone="problem">{errors.join(" ")}</Notice>}
      </div>
      {notAdded.length > 0 && (
        <Card title={notAdded.length === 1 ? "1 guardian wasn't added" : `${notAdded.length} guardians weren't added`} titleId="not-added-h" description="Add them on the family's page.">
          <List label="Guardians not added">
            {notAdded.map((g) => <ListRow key={`${String(g.familyId)} ${g.email}`} title={`${g.name}, ${g.email}`} meta={g.why}
              action={<Link className="link-line" href={familyPage(g.familyId)}>Open {g.family}</Link>} />)}
          </List>
        </Card>
      )}
      <div className="box-foot">
        <LinkButton size="lg" href="/staff/roster">Open the roster</LinkButton>
        <Button variant="outlined" onClick={onAgain}>Choose another file</Button>
      </div>
    </>
  );
}
