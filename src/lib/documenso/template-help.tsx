import "server-only";
import { SUBJECT_LABEL, guardianLabel } from "@/lib/forms/template";

/** How staff set a template up in Documenso so the portal can fill it in, beside the choice of one. */
export function TemplateHelp({ appliesTo }: { appliesTo: "family" | "student" }) {
  return (
    <p className="hint">In Documenso, give the template one or two signers and a signature field for each. Give the first signer
      read-only text fields labelled {appliesTo === "student" ? <><b>{SUBJECT_LABEL.student}</b> and </> : <><b>{SUBJECT_LABEL.family}</b> (if the family is named on it) and </>}
      <b>{guardianLabel(1)}</b>, and a second signer one labelled <b>{guardianLabel(2)}</b>.</p>
  );
}
