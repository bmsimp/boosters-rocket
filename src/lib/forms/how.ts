// How a form is signed (docs/superpowers/specs/2026-12-21-signing-design.md, section 2): in the portal, where families
// read its words and type their name, or in Documenso. Pure: pages, the season and the worker all read it.
import type { DocumensoFormSetting, FormSetting, PortalFormSetting, SignedIn } from "@/lib/db/schema";

/** True for a form signed in the portal. A setting saved before that was possible names no way, and is Documenso's. */
export const signedHere = (f: FormSetting | null | undefined): f is PortalFormSetting => f?.signedIn === "portal";
/** The Documenso template of a form signed there; null for one signed in the portal, or not written yet. */
export const templateOf = (f: FormSetting | null | undefined): DocumensoFormSetting | null => (f && f.signedIn !== "portal" ? f : null);
/** Whether families can sign it now: one signed in the portal always, one signed in Documenso only while Documenso is connected. */
export const canBeSigned = (f: FormSetting | null | undefined, documenso: boolean): boolean => signedHere(f) || (documenso && templateOf(f) !== null);

/** A form setting as its audit rows write it. */
export const settingFacts = (f: FormSetting | null) => (f === null ? null : signedHere(f) ? { signedIn: "portal" as SignedIn, signers: f.signers }
  : { templateId: f.templateId, templateTitle: f.templateTitle, templateUpdatedAt: f.templateUpdatedAt, signerRoles: f.signerRoles, signers: f.signers });
