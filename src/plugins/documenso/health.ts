// Documenso's line on the Health page and its status on Settings (the manifest's `health` and the slot `settings.status`),
// from what the portal recorded of its own calls: neither calls anything outside the portal. Documenso can't be asked
// whether its webhook is set up, so the line shows when one last arrived. Staff code only.
import "server-only";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { requirement, season, seasonStep, type FormSetting } from "@/lib/db/schema";
import { serviceOf, templateOf } from "@/lib/forms/how";
import { formsWaiting } from "@/lib/forms/job";
import { apiFailing, formsSummary } from "@/lib/forms/settings";
import type { HealthLine } from "@/lib/health/report";
import { evidenceHealth } from "@/lib/signed-forms/evidence-job";
import { accountingOn } from "@/plugins";
import type { SettingsStatus } from "@/plugins/types";

type Verdict = Pick<HealthLine, "state" | "word" | "says">;
const inDocumenso = (form: FormSetting | null): boolean => { const t = templateOf(form); return t !== null && serviceOf(t) === "documenso"; };

export async function documensoHealthLines(now: Date): Promise<HealthLine[]> {
  const [forms, waiting, seasonForms] = await Promise.all([
    formsSummary(), formsWaiting(now),
    // The current season's forms: which are signed in Documenso, which have no words or template yet (parents read "not ready" for them).
    db.select({ form: requirement.form }).from(requirement).innerJoin(seasonStep, eq(requirement.stepId, seasonStep.id)).innerJoin(season, eq(seasonStep.seasonId, season.id))
      .where(and(eq(season.isCurrent, true), eq(requirement.kind, "form"))),
  ]);
  const formsFix = { href: "/staff/settings/forms", label: "Open Forms settings" };
  const formsTimes = [{ label: "Last answered", at: forms.status.lastApiOkAt }, { label: "Last webhook", at: forms.status.lastWebhookAt }, { label: "Last asked about open forms", at: forms.status.lastAskedAt }];
  // Signed forms whose evidence (the sealed PDF, the certificate, the audit log) isn't kept yet, and any kept file a later fetch gave a different hash.
  const evidence = await evidenceHealth(now);
  const evidenceNotes = [
    ...(evidence.waiting > 0 ? [`Evidence waiting: ${evidence.waiting === 1 ? "1 signed form hasn't" : `${evidence.waiting} signed forms haven't`} had the signed copy and its record kept yet. The worker fetches them from Documenso a few at a time.`] : []),
    ...(evidence.late > 0 ? [`${evidence.late === 1 ? "1 signed form has" : `${evidence.late} signed forms have`} waited more than an hour for the signed copy to be kept. Check that Documenso answers, and the forms line above.`] : []),
    ...(evidence.otherCompany > 0 ? [`${evidence.otherCompany === 1 ? "1 signed form can't" : `${evidence.otherCompany} signed forms can't`} be filed yet: QuickBooks is connected to a company other than the one the roster was read from, so the portal can't look up whose form it is in QuickBooks, and asks Documenso nothing for it. Once QuickBooks is connected to the roster's company again it tries again on its own schedule (within a few hours), and this count goes by its last try until then. Check the QuickBooks line.`] : []),
    ...(evidence.mismatches > 0 ? [`${evidence.mismatches === 1 ? "1 signed form" : `${evidence.mismatches} signed forms`} came back from Documenso with a different file than the one kept. The first copy is kept; the audit log has the details (forms.evidence.mismatch).`] : []),
  ];
  if (forms.origin === null && evidence.waiting + evidence.mismatches === 0) {
    return [{ key: "forms", title: "Forms (Documenso)", state: "off", word: "Not set up", says: seasonForms.some((r) => inDocumenso(r.form)) ? "Not set up. A form signed in Documenso can't be signed until it is; one signed in the portal needs no service." : "Not set up. Forms signed in the portal don't need it.", times: [], notes: [], fix: formsFix }];
  } else {
    const failing = apiFailing(forms.status);
    const notes: string[] = [];
    if (waiting.open > 0) notes.push(`${waiting.open === 1 ? "1 form is" : `${waiting.open} forms are`} out for signing and not finished. The worker asks Documenso about each every few minutes.`);
    if (waiting.sealingLate > 0) notes.push(`${waiting.sealingLate === 1 ? "1 form was" : `${waiting.sealingLate} forms were`} signed by everyone more than an hour ago and Documenso still hasn't finished the signed copy. Check Documenso on its server: its signing certificate, and its timestamp service if one is set.`);
    if (!forms.webhookSecretSaved) notes.push("No webhook secret is made, so Documenso can't tell the portal when a form is signed. The portal still asks every few minutes.");
    notes.push(...evidenceNotes);
    const unwritten = seasonForms.filter((r) => r.form === null).length;
    if (unwritten > 0) notes.push(`${unwritten === 1 ? "1 form requirement" : `${unwritten} form requirements`} of the current season ${unwritten === 1 ? "isn't" : "aren't"} written yet, so parents read that ${unwritten === 1 ? "it isn't" : "they aren't"} ready.`);
    const verdict: Verdict = forms.origin === null ? { state: "attention", word: "Needs attention", says: "Forms aren't set up any more, but signed forms still wait to have their evidence kept, or a kept file was found changed." }
      : !forms.tokenReadable ? { state: "attention", word: "Needs attention", says: "The saved API token can't be opened with this server's encryption key. Enter it again in Forms settings." }
      : failing ? { state: "attention", word: "Needs attention", says: "The last call to Documenso failed. Parents can't open a form to sign until it answers again." }
        : evidence.otherCompany > 0 ? { state: "attention", word: "Needs attention", says: `Connected to Documenso at ${forms.origin}, but signed forms can't be filed while QuickBooks is connected to a company other than the one the roster was read from.` }
        : waiting.sealingLate > 0 ? { state: "attention", word: "Needs attention", says: `Connected to Documenso at ${forms.origin}, but signed forms are waiting too long to be finished.` }
          : evidence.late > 0 || evidence.mismatches > 0 ? { state: "attention", word: "Needs attention", says: `Connected to Documenso at ${forms.origin}, but ${evidence.mismatches > 0 ? "a signed form's file came back different from the one kept" : "signed forms are waiting too long for their evidence to be kept"}.` }
          : !forms.status.lastApiOkAt ? { state: "attention", word: "Not checked", says: `Set up for Documenso at ${forms.origin}, but no call has worked yet. Check the connection in Forms settings.` }
            : { state: "ok", word: "Connected", says: `Connected to Documenso at ${forms.origin}.` };
    // Forms that can't be filed while QuickBooks is connected to another company are QuickBooks' connection to mend, not
    // Documenso's: the way to it is QuickBooks. A family with no link is no warning: its evidence is kept with no copy.
    const otherCompanyOnly = evidence.otherCompany > 0 && forms.origin !== null && forms.tokenReadable && !failing;
    return [{ key: "forms", title: "Forms (Documenso)", ...verdict, times: formsTimes, fix: verdict.state !== "attention" ? null
      // QuickBooks' settings, only while it is on: while it is off its page answers Not found (stage 5's slice P3).
      : otherCompanyOnly && (await accountingOn())?.key === "quickbooks" ? { href: "/staff/settings/quickbooks", label: "Open QuickBooks settings" } : formsFix,
      notes: [...(failing && forms.status.lastApiError ? [`The failure: ${forms.status.lastApiError}.`] : []), ...notes] }];
  }
}

/** Its row on Integrations and its line in the Settings rail. */
export async function documensoSettingsStatus(): Promise<SettingsStatus> {
  const f = await formsSummary();
  const status: SettingsStatus["status"] = f.origin === null ? { tone: "neutral", words: "Not set up" }
    : !f.tokenReadable ? { tone: "due", words: "Token can't be read" }
    : apiFailing(f.status) ? { tone: "due", words: "Last call failed" }
    : !f.status.lastApiOkAt ? { tone: "due", words: "Not checked yet" }
    : { tone: "done", words: "Connected" };
  return { status, badge: null };
}
