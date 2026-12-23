import Link from "next/link";
import { notFound } from "next/navigation";
import { parentLayoutCtx, requireParentPage } from "@/lib/guards";
import { findMyRecord } from "@/lib/forms/my-evidence";
import { findMyForm } from "@/lib/forms/my-forms";
import { SignedFormBoxes } from "@/app/components/signed-form";
import { PrintButton } from "./print-button";

/** The form's own name, found within the session's family as the page finds it; plain "Form" for every refusal. */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<{ title: string }> {
  const [{ id }, ctx] = await Promise.all([params, parentLayoutCtx()]);
  const form = ctx ? await findMyForm(ctx, id) : null;
  return { title: form?.line.title ?? "Form" };
}
export const dynamic = "force-dynamic";

/**
 * A form the family signed in the portal, made for printing (screen 6 of design/mocks/signing/index.html): the words
 * as they were signed, and who signed. The id in the address is untrusted: findMyRecord() looks it up within the
 * session's family, and anything else answers 404, a form not signed yet and one signed in a signing service included.
 */
export default async function SignedFormPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await requireParentPage(`/forms/${id}/record`);
  const record = await findMyRecord(ctx, id);
  if (!record) notFound();
  return (
    <main className="wrap single forms-page record-page">
      <h1 className="page-title">{record.form}</h1>
      <p className="lede">{["Signed for " + (record.signedFor ?? record.family ?? "your family"), record.club, record.season].filter(Boolean).join(" · ")}<span className="no-print"> · <Link href={`/forms/${id}`}>Back to this form</Link></span></p>
      <SignedFormBoxes record={record} actions={<PrintButton />} />
    </main>
  );
}
