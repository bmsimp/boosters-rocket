// How a form is signed (docs/superpowers/specs/2026-12-21-signing-design.md, section 2): in the portal, where families
// read its words and type their name, or in the signing service that is on. Pure: pages, the season and the worker all read it.
import type { FormSetting, PortalFormSetting, ServiceFormSetting, SignedIn } from "@/lib/db/schema";

/** True for a form signed in the portal. */
export const signedHere = (f: FormSetting | null | undefined): f is PortalFormSetting => f?.signedIn === "portal";
/** The template of a form signed in a signing service; null for one signed in the portal, or not written yet. */
export const templateOf = (f: FormSetting | null | undefined): ServiceFormSetting | null => (f && f.signedIn !== "portal" ? (f as ServiceFormSetting) : null);
/** Which service a form's template is in, by its plugin's key. A setting saved before a form named one is from when there was only Documenso. */
export const serviceOf = (f: ServiceFormSetting): string => f.signedIn ?? "documenso";
/** Whether families can sign it now: one signed in the portal always, one signed in a service only while that service is on and connected (`service`, signingReady()). */
export function canBeSigned(f: FormSetting | null | undefined, service: { key: string } | null): boolean {
  const template = templateOf(f);
  return signedHere(f) || (service !== null && template !== null && serviceOf(template) === service.key);
}

/** A form setting as its audit rows write it. */
export const settingFacts = (f: FormSetting | null) => (f === null ? null : signedHere(f) ? { signedIn: "portal" as SignedIn, signers: f.signers }
  : templateFacts(templateOf(f)!));
const templateFacts = (f: ServiceFormSetting) => ({ signedIn: serviceOf(f), templateId: f.templateId, templateTitle: f.templateTitle, templateUpdatedAt: f.templateUpdatedAt, signerRoles: f.signerRoles, signers: f.signers });
