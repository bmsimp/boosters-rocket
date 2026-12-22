import { formSettingOf, templateChoices } from "@/lib/forms/attach";
import { signedHere, templateOf } from "@/lib/forms/how";
import { getFormsConfig } from "@/lib/forms/settings";
import { SUBJECT_LABEL, guardianLabel } from "@/lib/forms/template";
import { newestVersion, wordsOf } from "@/lib/forms/words";
import { renderBody } from "@/lib/messages/body";
import { Card, Drawer, KeyValue, LocalTime, Notice } from "@/app/components/ui";
import { attachFormTemplateAction, saveFormWordsAction } from "./form-actions";
import { FormTemplateForm } from "./form-template-form";
import { FormToSign } from "./form-to-sign";
import { WHO_SIGNS } from "./who-signs";

/**
 * The form part of a requirement's page (v1 spec §9.1; docs/superpowers/specs/2026-12-21-signing-design.md, section 2):
 * how the form is signed, its words or its Documenso template, and who must sign; and, for staff who may change the
 * season, the way to write it or attach one. Nothing for a requirement of another kind. It reads no family's data.
 * The words are drawn as text (renderBody()), and the template's name is Documenso's text, written as text only.
 */
export async function FormTemplateBox({ requirementId, appliesTo, canChange }: { requirementId: string; appliesTo: "family" | "student"; canChange: boolean }) {
  const form = await formSettingOf(requirementId);
  if (!form) return null;
  const { setting } = form;
  const template = templateOf(setting);
  const [connected, version] = await Promise.all([getFormsConfig().then((c) => c !== null), newestVersion(requirementId)]);
  const words = version ? wordsOf(version.body) : null;
  const card = { title: "The form to sign", titleId: "form-template-h" } as const;

  const details = template && (
    <>
      <KeyValue items={[
        { key: "how", label: "How it's signed", value: "In Documenso" },
        { key: "template", label: "Template", value: template.templateTitle || template.templateId },
        { key: "who", label: "Who must sign", value: template.signers === "any" ? WHO_SIGNS.any
          : template.signerRoles === 1 ? "Every guardian was chosen, and the template has one signer: one guardian signs" : `${WHO_SIGNS.every}, up to two` },
        { key: "attached", label: "Attached", value: <LocalTime iso={template.attachedAt} /> },
        { key: "changed", label: "Last changed in Documenso", value: <><LocalTime iso={template.templateUpdatedAt} />, when it was attached</> },
      ]} />
      {!connected && <Notice tone="warning" live="none">Documenso isn&apos;t connected, so families can&apos;t sign this form.</Notice>}
    </>
  );

  if (!canChange) {
    return (
      <Card {...card}>
        {signedHere(setting) && words ? (
          <>
            {renderBody(words, { fileHref: () => "" })}
            <KeyValue items={[{ key: "how", label: "How it's signed", value: "In the portal" }, { key: "who", label: "Who must sign", value: WHO_SIGNS[setting.signers] }]} />
          </>
        ) : details ?? <p>This form isn&apos;t written yet, so families can&apos;t sign it.</p>}
        <p className="hint">Someone who can change seasons can change this form.</p>
      </Card>
    );
  }

  // Documenso is asked for its templates only for someone who can attach one.
  const choices = connected ? await templateChoices() : null;
  return (
    <Card {...card}>
      <FormToSign how={template ? "documenso" : signedHere(setting) ? "portal" : null} signers={setting?.signers ?? "any"} words={words} version={version?.id ?? null} documenso={connected}
        save={saveFormWordsAction.bind(null, requirementId)}
        template={(
          <>
            {details || <p>No template is attached yet.</p>}
            <p className="hint">Have the club&apos;s lawyer read the form&apos;s words before families sign it. The portal checks the template&apos;s fields, not what it says, and gives no legal advice.</p>
            {/* The owner's exact words (issue #273), beside the button and not in its Drawer, so they are read before it opens. */}
            {connected && <p className="hint">Don&apos;t ask for allergies, medicines or other health details: signed forms are kept for good.</p>}
            {connected && (
              // In a Drawer: drawn again after a template is attached, it stays open, with what the action said on the screen.
              <Drawer param="template" variant={template ? "outlined" : "filled"} label={template ? "Change the template or signers" : "Attach a template"}
                description={template ? "Signed forms stay as they are; unsigned ones use the new template next time a guardian opens them." : undefined}>
                <p className="hint">In Documenso, give the template one or two signers and a signature field for each. Give the first signer
                  read-only text fields labelled {appliesTo === "student" ? <><b>{SUBJECT_LABEL.student}</b> and </> : <><b>{SUBJECT_LABEL.family}</b> (if the family is named on it) and </>}
                  <b>{guardianLabel(1)}</b>, and a second signer one labelled <b>{guardianLabel(2)}</b>.</p>
                {choices === null && <p className="hint">Documenso&apos;s templates couldn&apos;t be listed just now. Paste the address of the template&apos;s page instead.</p>}
                <FormTemplateForm choices={choices} current={template?.templateId ?? null} signers={setting?.signers ?? "any"} save={attachFormTemplateAction.bind(null, requirementId)} />
              </Drawer>
            )}
          </>
        )} />
    </Card>
  );
}
