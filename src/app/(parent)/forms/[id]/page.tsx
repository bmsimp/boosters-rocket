import { notFound } from "next/navigation";
import { parentLayoutCtx, requireParentPage } from "@/lib/guards";
import { CONSENT_TEXT } from "@/lib/forms/consent";
import { findMyForm } from "@/lib/forms/my-forms";
import { findMyRecord, mySignedDownloads } from "@/lib/forms/my-evidence";
import { openMyForm, type FormView } from "@/lib/forms/signing";
import { renderBody } from "@/lib/messages/body";
import { STATE_WORDS } from "@/lib/forms/states";
import { signingProvider } from "@/plugins";
import { dueState } from "@/lib/due";
import { CalendarDate } from "../../../components/calendar-date";
import { StateWords } from "../../../components/state-words";
import { LinkButton } from "../../../components/ui/button";
import { FormChanges, FormWords, SignHere, SignedAnswer } from "./sign-here";
import { AgreeButton, FinishingNote, SigningFrame, StartAgainButton } from "./signing";
import { PageHeader } from "@/app/components/ui";

/**
 * The page's title is the form's own name, what a screen reader says on arriving. It is found as the page finds it,
 * within the session's family (findMyForm); with no session, or a form that isn't the family's, it is plain "Form",
 * the same for every refusal. The guard itself is the page's: this only names it.
 */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<{ title: string }> {
  const [{ id }, ctx] = await Promise.all([params, parentLayoutCtx()]);
  const form = ctx ? await findMyForm(ctx, id) : null;
  return { title: form?.line.title ?? "Form" };
}
// Every open reads the form's state, and a guardian's own signing token, from the signing service: never from a cache.
export const dynamic = "force-dynamic";

const listed = (names: string[]) => (names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** Who the document was made for, and who has signed: the family's own guardians, by name. */
function Signers({ signers }: { signers: FormView["signers"] }) {
  if (signers.length === 0) return null;
  return (
    <ul className="reqs signers">{signers.map((s, i) => (
      <li key={i}><span className="what">{s.name}{s.you ? " (you)" : ""}</span><StateWords state={s.signed ? "done" : "todo"} words={s.signed ? "Has signed" : "Hasn't signed yet"} /></li>
    ))}</ul>
  );
}

/**
 * One form, for the signed-in guardian to read and sign (v1 spec §9.2).
 *
 * The id in the address is untrusted: findMyForm() looks it up within the session's family and among the forms that
 * family's season asks for, and anything else answers 404, the same as an id that doesn't exist.
 *
 * Before the guardian has agreed to sign electronically, the page shows the consent text and nothing has been made
 * or read in a signing service. After it, a form signed in the portal is on the page itself, its words in full and a name to
 * type (docs/superpowers/specs/2026-12-21-signing-design.md); for any other the page shows the signing service's frame: its address holds this guardian's own
 * signing token, read from the service as the page is drawn, never stored, and sent to nobody else.
 */
export default async function FormPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await requireParentPage(`/forms/${id}`);
  const form = await findMyForm(ctx, id);
  if (!form) notFound();
  const view = await openMyForm(ctx, form);
  const { step } = view;
  // The signed copy the club kept, once it is kept: the download is the family's own, found by the same rule.
  const parts = step.kind === "complete" ? (await mySignedDownloads(ctx, [form.row.id])).get(form.row.id) ?? 0 : 0;
  const filing = form.row.evidenceOwed && (await signingProvider())?.key === form.row.signedIn;
  // The same for a form signed in the portal: its page to open and print.
  const record = step.kind === "complete" && view.here && (await findMyRecord(ctx, form.row.id)) !== null;
  // A waiver is the club's word on the requirement; the form's own state is said beside it only when it was signed.
  const waived = form.line.state === "waived" && step.kind !== "complete";
  // The same words as the Forms list: "not ready" only for a form nothing has been made for yet.
  const stateWords = step.kind === "not_ready" && form.row.state === "not_opened" ? STATE_WORDS.notReady : view.words;
  const due = form.line.dueOn && step.kind !== "complete" && !waived ? dueState(form.line.dueOn, form.today) : null;
  const signingFor = form.subject.who === "student" ? form.subject.name : `your family, ${form.subject.name}`;
  const others = view.signers.filter((s) => !s.signed && !s.you).map((s) => s.name);
  return (
    <main className="wrap single forms-page">
      <PageHeader title={form.line.title} back={{ href: "/forms", label: "Back to Forms" }}
        lede={<>{form.subject.who === "student" ? <>For {form.subject.name}</> : <>For your family, {form.subject.name}</>} · {form.stepName}</>} />

      <FormChanges>
      <section className="box" aria-labelledby="form-h">
        {/* The state says "Signed" once, with its icon: the heading and the thanks don't say it again. */}
        <h2 id="form-h">{step.kind === "consent" ? CONSENT_TEXT.heading : step.kind === "read" ? "Read and sign" : "This form"}</h2>
        {waived ? <StateWords state="waived" words={form.line.words} />
          : <StateWords state={step.kind === "complete" ? "done" : "todo"} words={stateWords} />}
        {due && <p className="help">{due.lead} <CalendarDate iso={form.line.dueOn!} />{due.tail}</p>}

        {step.kind === "not_ready" && <p className="help">The club is still getting this form ready. You can sign it here once it is.</p>}

        {step.kind === "consent" && (
          <div className="consent">
            {CONSENT_TEXT.paragraphs.map((p) => <p key={p}>{p}</p>)}
            <AgreeButton requestId={form.row.id} label={CONSENT_TEXT.agree} />
          </div>
        )}

        {step.kind === "read" && (
          <>
            <FormWords>{renderBody(step.body, { fileHref: () => "" })}</FormWords>
            <SignHere key={step.versionId} requestId={form.row.id} versionId={step.versionId} signingFor={signingFor} />
          </>
        )}

        {step.kind === "sign" && <SigningFrame requestId={form.row.id} place={step.place} title={form.line.title} />}

        {step.kind === "waiting" && (
          <SignedAnswer>{step.signedByYou ? "Thank you, you've signed. " : ""}{others.length > 0
            ? view.here && step.signedByYou ? <>It still needs {listed(others)} to sign, and then we&apos;ll email you a copy.</>
              : <>It still needs {listed(others)} to sign. They can sign it from their own Forms page.</>
            : <>It still needs another guardian to sign.</>}</SignedAnswer>
        )}

        {step.kind === "sealing" && (
          <>
            <p className="help">Everyone has signed. The signed copy will be ready in a few seconds, and there&apos;s nothing more to do.</p>
            <FinishingNote requestId={form.row.id} />
          </>
        )}

        {step.kind === "complete" && (
          <>
            <SignedAnswer>{record && step.signedByYou ? "Thank you! There's nothing more to do. We'll email you a copy." : "Thank you! There's nothing more to do for this form."}</SignedAnswer>
            {record ? (
              <div className="box-foot"><LinkButton variant="outlined" href={`/forms/${form.row.id}/record`}>Open the signed form</LinkButton></div>
            ) : parts > 0 ? (
              <div className="box-foot">{Array.from({ length: parts }, (_, i) => (
                <a key={i} className="btn btn-outlined" href={`/forms/${form.row.id}/signed${i === 0 ? "" : `?part=${i + 1}`}`} download="signed-form.pdf">
                  Download the signed form{parts > 1 ? ` (part ${i + 1})` : ""}
                </a>))}
              </div>
            ) : form.row.evidenceOwed && !filing
              // Its service was turned off before the portal kept the copy: none is on its way.
              ? <p className="help">There&apos;s no copy to download here. If you need one, just ask the club.</p>
              : filing
              ? <p className="help">The club is filing the signed copy. You&apos;ll be able to download it here soon.</p>
              // Filed, but not offered to this family (signed by guardians of another family, before a student moved here).
              : <p className="help">The club keeps the signed copy. If you&apos;d like one, just ask the club.</p>}
          </>
        )}

        {step.kind === "declined" && (
          <>
            <p className="help">This form was declined, so it isn&apos;t signed. {step.canRestart ? "If that wasn't meant, you can start it again and sign it." : "If that wasn't meant, ask the club and they'll help."}</p>
            {step.canRestart && <StartAgainButton requestId={form.row.id} />}
          </>
        )}

        {step.kind === "unavailable" && (
          <>
            <p className="help" role="status">We can&apos;t show this form right now. Nothing is lost. Please try again in a few minutes.</p>
            <div className="box-foot"><a className="btn btn-outlined" href={`/forms/${form.row.id}`}>Try again</a></div>
          </>
        )}

        <Signers signers={view.signers} />
      </section>
      </FormChanges>
    </main>
  );
}
