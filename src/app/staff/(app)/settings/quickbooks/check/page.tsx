import { DataTable } from "@/app/components/data-table";
import { Notice } from "@/app/components/notice";
import { LocalTime } from "@/app/components/local-time";
import { StateWords } from "@/app/components/state-words";
import { requirePluginPage } from "@/lib/guards";
import type { CheckResult } from "@/lib/db/schema";
import { codeWords, EXPECTATIONS, expectation, notRunWords, OUTCOME_WORDS, stopWords } from "@/plugins/quickbooks/sandbox-check/expectations";
import { checkPageView, NOT_READY_WORDS, type RunView } from "@/plugins/quickbooks/sandbox-check/view";
import { runCheckAction } from "./actions";
import { RunCheckButton } from "./run-button";

export const metadata = { title: "Check the portal's requests" };
export const dynamic = "force-dynamic";

const STATE = { as_expected: "done", learned: "done", not_as_expected: "todo", not_run: "waived" } as const;
const AGAINST = (r: Pick<RunView, "environment" | "writes">) => (r.environment === "production" ? "The club's real books (reads only)" : r.writes ? "An Intuit sandbox company (reads and changes)" : "An Intuit sandbox company (reads only)");
const RESULT_WORDS: Record<NonNullable<RunView["outcome"]>, string> = {
  passed: "Every request the check tried got the expected answer", not_as_expected: "Some requests didn't answer as the portal expects",
  incomplete: "Finished, but some changes weren't tried", stopped: "Stopped before it finished", cut_off: "Cut off before it finished",
};

/** What one request found, in words: what was learned, or why it wasn't tried, and what an unexpected answer means. */
function Found({ r }: { r: CheckResult }) {
  const x = expectation(r.key);
  if (!x) return null;
  if (r.outcome === "not_run") return <>{notRunWords(r.code)}</>;
  const ifNot = typeof x.ifNot === "function" ? x.ifNot(r.learned) : x.ifNot;
  // Pages that didn't line up may only mean a record changed, and the code's words say so. So may reads made at
  // different times that gave different answers, of the rows that compare them (`compared`). Nothing yet says the portal must.
  const codeChange = x.codeChange && r.code !== "pages_moved";
  const mayHaveChanged = r.learned.compared !== undefined && [r.learned.differ, r.learned.missing].some((n) => typeof n === "number" && n > 0);
  const learned = Object.keys(r.learned).length ? x.learned(r.learned) : `QuickBooks answered with ${codeWords(r.code)}.`;
  return (
    <>
      <p>{learned}</p>
      {r.outcome === "not_as_expected" && ifNot && <p>{ifNot}{mayHaveChanged ? " A record may have changed during the check, so run it again; if this keeps happening, tell whoever maintains the portal."
        : codeChange ? " This is a change to the portal for whoever maintains it; the check changes nothing by itself." : ""}</p>}
      {r.outcome === "not_as_expected" && codeChange && <p className="hint">For the maintainer: {x.where}.</p>}
    </>
  );
}

function Results({ run, group, caption }: { run: RunView; group: "reads" | "writes"; caption: string }) {
  // A run holds the results of the steps it had: one the check learned since is shown as not part of it, never as stopped.
  const rows = EXPECTATIONS.filter((x) => x.group === group).map((x) => ({ x, r: run.results.find((r) => r.key === x.key) ?? { key: x.key, outcome: "not_run" as const, code: "added_since", learned: {} } }));
  return (
    <DataTable caption={caption} className="check-results" rowKey={(row) => row.x.key} rows={rows} columns={[
      { key: "request", header: "Request", rowHeader: true, cell: (row) => row.x.title },
      { key: "expects", header: "What the portal expects", cell: (row) => row.x.expects },
      { key: "result", header: "Result", cell: (row) => <StateWords state={STATE[row.r.outcome]} words={OUTCOME_WORDS[row.r.outcome]} /> },
      { key: "found", header: "What it found", cell: (row) => <Found r={row.r} /> },
    ]} />
  );
}

/**
 * Check the portal's requests (Admin only): one button that sends QuickBooks every request the portal makes and says,
 * for each, whether QuickBooks answered as the portal expects and what it learned. A step page of the QuickBooks
 * settings section. QuickBooks text is never shown here: the results hold codes, counts and host names, and the
 * check's own record names.
 */
export default async function CheckRequestsPage() {
  await requirePluginPage("quickbooks", "Settings.QuickBooks.ReadWrite");
  const view = await checkPageView();
  const latest = view.latest;
  return (
    <main className="wrap single">
      <p className="back-to-settings"><a href="/staff/settings/quickbooks">Back to QuickBooks settings</a></p>
      <h1 className="page-title">Check the portal&apos;s requests</h1>
      <p className="lede">The portal&apos;s requests to QuickBooks were written from Intuit&apos;s documentation. This check sends each of them to the connected company and says whether QuickBooks answered as the portal expects, and what it learned. It shows no family&apos;s name, amount or address: only counts, codes and the names of web addresses.</p>

      <section className="box" aria-labelledby="check-what-h"><h2 id="check-what-h">What it does</h2>
        {view.environment === "production"
          ? <Notice tone="info" live="none">This is the club&apos;s real books, so the check only reads. The requests that change things are off: they would make test families and an invoice in the real books. To check those, connect an Intuit sandbox company and run it there.</Notice>
          : <p>It reads the customer types, the customers, the products and services and some invoices. Then, in this Intuit sandbox company only, it makes two test families, a student and a parent, all named &ldquo;Boosters Rocket check&rdquo; with the date, and email addresses at example.com, which can receive no mail. It changes only those: their phone, address, email and name, moves the student, makes a $1.00 invoice on the student, and a second one that also carries its own address at example.com to see whether QuickBooks then gives it a Pay link (its email status stays not set, so nothing is emailed), and voids both. At the end it makes every one of them inactive. QuickBooks deletes no customer, so they stay in the sandbox, inactive.</p>}
        <p>It takes a minute or two. Nothing it finds changes how the portal works: where a request answers differently, the result says what to do.</p>
      </section>

      {view.open.length > 0 && (
        <Notice tone="warning" title="Left from a check that didn't finish" titleId="check-open-h">
          <p>These test records are still active in the connected company. The next run makes them inactive first.</p>
          <ul className="notice-list">{view.open.map((o) => <li key={o.id}>{o.name}{o.lastCode ? ` (the last try answered ${codeWords(o.lastCode)})` : ""}</li>)}</ul>
        </Notice>
      )}

      <section className="box" aria-labelledby="check-run-h"><h2 id="check-run-h">Run the check</h2>
        {view.readiness.ok ? <RunCheckButton run={runCheckAction} /> : <Notice tone="warning" live="none">{NOT_READY_WORDS[view.readiness.reason]}</Notice>}
      </section>

      {latest && (
        <section className="box" aria-labelledby="check-last-h"><h2 id="check-last-h">The last check</h2>
          <dl className="details">
            <dt>When</dt><dd><LocalTime iso={latest.startedAt} /></dd>
            <dt>By</dt><dd>{latest.startedBy ?? "Unknown"}</dd>
            <dt>Against</dt><dd>{AGAINST(latest)}{latest.thisCompany ? "" : ", not the company connected now"}</dd>
            <dt>Result</dt><dd>{latest.outcome === null ? "Still running" : RESULT_WORDS[latest.outcome]}</dd>
          </dl>
          {(latest.outcome === "stopped" || latest.outcome === "cut_off") && <Notice tone="warning" live="none">{stopWords(latest.stopCode)}</Notice>}
          {latest.outcome === "incomplete" && <Notice tone="warning" live="none">Some of the changes weren&apos;t tried, so this check doesn&apos;t show that they work. Each row under Changing that reads &ldquo;Not tried&rdquo; says why. Once that is put right, run the check again.</Notice>}
          <h3 className="table-head">Reading</h3>
          <Results run={latest} group="reads" caption="What the portal reads from QuickBooks" />
          <h3 className="table-head">Changing (sandbox only)</h3>
          <Results run={latest} group="writes" caption="What the portal changes in QuickBooks" />
        </section>
      )}

      {view.earlier.length > 0 && (
        <section className="box" aria-labelledby="check-earlier-h"><h2 id="check-earlier-h">Earlier checks</h2>
          <DataTable caption="Earlier checks" captionHidden rowKey={(r) => r.id} rows={view.earlier} columns={[
            { key: "when", header: "When", rowHeader: true, sorted: "descending", cell: (r) => <LocalTime iso={r.startedAt} /> },
            { key: "by", header: "By", cell: (r) => r.startedBy ?? "Unknown" },
            { key: "against", header: "Against", cell: (r) => `${AGAINST(r)}${r.thisCompany ? "" : ", another company"}` },
            { key: "result", header: "Result", cell: (r) => (r.outcome === null ? "Still running" : RESULT_WORDS[r.outcome]) },
          ]} />
        </section>
      )}
    </main>
  );
}
