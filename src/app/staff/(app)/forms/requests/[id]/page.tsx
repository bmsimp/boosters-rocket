import { notFound } from "next/navigation";
import { requireStaffPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { writeAudit } from "@/lib/audit/log";
import { loadRequest } from "@/lib/signed-forms/evidence";
import { CELL_WORDS, RESTART_HERE, RESTART_THERE, cellState, cellTone, restartWords } from "@/lib/signed-forms/rules";
import { LocalTime } from "../../../../../components/local-time";
import { StateWords } from "../../../../../components/state-words";
import { DataTable } from "../../../../../components/data-table";
import { Notice } from "../../../../../components/notice";
import { remindRequestAction, startAgainAction } from "../../actions";
import { RemindButton, StartAgainForm } from "../../forms";
import { requestRecords } from "@/lib/forms/requests";
import { serviceName } from "@/lib/forms/service";
import { signingProvider } from "@/plugins";
import { recordNameWords } from "@/lib/families/words";
import { LinkButton, PageHeader } from "@/app/components/ui";

export const metadata = { title: "Form" };
export const dynamic = "force-dynamic";

/**
 * One family's or student's form, as it stands: who it was made for, who has signed, the consents, and what staff can
 * do about it (remind, start again). A staff read of one family's data: audited (forms.request.read) before anything
 * is shown. The id in the address is checked before it is looked up.
 */
export default async function FormRequestPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireStaffPage("Forms.Signature.Read");
  const { id } = await params;
  const view = await loadRequest(id);
  if (!view) notFound();
  await writeAudit({ actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, action: "forms.request.read", permission: "Forms.Signature.Read",
    targetType: "signature_request", targetId: view.row.id, ip: ctx.ip, after: requestRecords(view.row) });
  const { row } = view;
  const state = cellState({ covered: true, waived: false, ready: view.ready, here: view.here, request: row });
  const there = serviceName(row.signedIn);
  // Its service is off since: Start again asks nothing of it, and leaves the declined document there.
  const off = row.signedIn !== null && row.signedIn !== "portal" && (await signingProvider())?.key !== row.signedIn;
  const left = off && row.state === "declined";
  const writes = can(ctx.effective, "Forms.Signature.ReadWrite");
  const open = row.state !== "complete";
  const restartable = open && (row.documentId !== null || row.signedIn === "portal");
  return (
    <main className="wrap single">
      <PageHeader title={view.title} back={{ href: "/staff/forms", label: "Back to signed forms" }}
        lede={<>For {view.appliesTo === "family" ? `the family, ${recordNameWords(view.familyName, "family")}` : `${recordNameWords(view.subjectName, "student")}, of ${recordNameWords(view.familyName, "family")}`}.</>} />

      <section className="box" aria-labelledby="state-h">
        <h2 id="state-h">Where it stands</h2>
        <StateWords state={cellTone(state)} words={CELL_WORDS[state]} />
        <p className="help">{view.signersMode === "every" ? view.here ? "Every guardian with a sign-in signs it." : "Every guardian with a sign-in signs it, up to the template's signers." : "Any one guardian signs it."}</p>
        {view.evidenceId && <p><LinkButton variant="outlined" href={`/staff/forms/evidence/${view.evidenceId}`}>Open the signed form and its evidence</LinkButton></p>}
        {row.state === "complete" && !view.evidenceId && off && <Notice tone="info" live="none">Signed. {there} was turned off before the portal kept the signed copy.</Notice>}
        {row.state === "complete" && !view.evidenceId && !off && <Notice tone="info" live="none">Signed and sealed. The signed copy is being fetched from {there} and filed; its evidence will be here soon.</Notice>}
        {row.signers.length > 0 && (
          <DataTable caption="Each guardian who signs it, and whether they have" captionHidden rows={row.signers} rowKey={(s) => s.parentId || (s.recipientId ?? s.email)} columns={[
            { key: "name", header: "Guardian", rowHeader: true, cell: (s) => s.name },
            { key: "email", header: "Email", cell: (s) => s.email },
            { key: "signed", header: "Signed", cell: (s) => (s.signedAt ? <LocalTime iso={s.signedAt} /> : "Hasn't signed yet") },
          ]} />
        )}
        {row.evidenceError && row.evidenceOwed && !off && <Notice tone="warning" live="none">The last try at fetching the signed copy failed ({row.evidenceError}). The worker tries again{row.evidenceNextAt ? <> after <LocalTime iso={row.evidenceNextAt.toISOString()} /></> : " soon"}.</Notice>}
      </section>

      <section className="box" aria-labelledby="consent-h">
        <h2 id="consent-h">Consent to sign electronically</h2>
        {view.consents.length === 0 ? <p>No guardian has agreed yet.</p> : (
          <DataTable caption="Each guardian's consent to sign electronically" captionHidden rows={view.consents.map((c, i) => ({ ...c, key: String(i) }))} rowKey={(c) => c.key} columns={[
            { key: "name", header: "Guardian", rowHeader: true, cell: (c) => c.parentName },
            { key: "text", header: "Consent text", cell: (c) => `Text of ${c.textVersion}` },
            { key: "at", header: "Agreed", cell: (c) => <LocalTime iso={c.agreedAt.toISOString()} /> },
          ]} />
        )}
      </section>

      {/* A reminder about a form nobody can sign yet would reach nobody. */}
      {writes && open && view.ready && (
        <section className="box" aria-labelledby="remind-h">
          <h2 id="remind-h">Remind</h2>
          <p>Emails the guardians who still have to sign it, with a link to the form. Nobody is reminded about one form more than once a day.</p>
          <RemindButton label="Remind now" run={remindRequestAction.bind(null, row.id)} />
        </section>
      )}

      {writes && restartable && (
        <section className="box" aria-labelledby="restart-h">
          <h2 id="restart-h">Start again</h2>
          {/* For a form signed here the reasons to choose from say as much. */}
          {!view.here && !left && <p>Use it when the form was declined, isn&apos;t sealed six hours after everyone signed, is gone from {there}, or a guardian who must sign can&apos;t reach it.</p>}
          <StartAgainForm reasons={(view.here ? RESTART_HERE : RESTART_THERE.filter((r) => r !== "not_sealed" || row.state !== "declined")).map((value) => ({ value, label: restartWords(there)[value] }))}
            consequence={view.here ? "Every guardian signs again, on the form's words as they are now. The signatures so far are kept, but no longer count."
              : left ? `The declined document stays in ${there}. ${view.ready ? "The family can sign the form again from their Forms page." : "The family can sign once staff write the form in the portal, under Seasons."}`
              : `The document in ${there} is withdrawn, and the family reads only that the form is ready to sign again.`} run={startAgainAction.bind(null, row.id)} />
        </section>
      )}
    </main>
  );
}
