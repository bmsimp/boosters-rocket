// Staff attach a signing service's template to a form requirement and say who must sign (v1 spec §9.1). The service
// reads the template and refuses it, in plain words, unless documents can safely be made from it (`checkTemplate()`).
// One transaction with its audit row. Reads no family's data.
import "server-only";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { requirement, type ServiceFormSetting, type FormSetting } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { settingFacts } from "./how";
import { signingReady, stillOn } from "./service";

export type AttachOp = { actor: Actor; ip: string | null; permission?: string };
type Done<T = object> = ({ ok: true } & T) | { ok: false; errors: string[] };
export const SETUP_FIRST = "No signing service is connected. An Admin turns one on and connects it under Settings, Integrations; then a template can be attached.";
const GONE = "That isn't there any more. Reload the page.";

/** The templates the signing service has, for staff to pick from; null when none is connected or it can't list them now. */
export async function templateChoices(): Promise<{ id: string; title: string }[] | null> {
  return (await signingReady())?.service.templates() ?? null;
}

/** The form part of a requirement, for its staff page: null for a requirement that isn't a form, `setting` null until it is written here or a template is attached. */
export async function formSettingOf(requirementId: string): Promise<{ setting: FormSetting | null } | null> {
  const [r] = await db.select({ kind: requirement.kind, form: requirement.form }).from(requirement).where(eq(requirement.id, requirementId));
  return r && r.kind === "form" ? { setting: r.form ?? null } : null;
}

/**
 * Attaches a template to a form requirement, or replaces the one it has. `template` is what staff picked or pasted:
 * the template's id, or the address of its page in the service. Documents already signed by someone stay as they are;
 * one nobody has signed is made again from the new template the next time a guardian opens it.
 */
export async function attachTemplate(requirementId: string, input: { template: string; signers: "any" | "every" }, o: AttachOp): Promise<Done<{ setting: ServiceFormSetting }>> {
  const [found] = await db.select().from(requirement).where(eq(requirement.id, requirementId));
  if (!found) return { ok: false, errors: [GONE] };
  if (found.kind !== "form") return { ok: false, errors: ["Only a form requirement has a template."] };
  const signing = await signingReady();
  if (!signing) return { ok: false, errors: [SETUP_FIRST] };
  const check = await signing.service.checkTemplate(input.template, found.appliesTo);
  if (!check.ok) return { ok: false, errors: check.errors };
  const t = check.template;
  const setting: ServiceFormSetting = { signedIn: signing.key, templateId: t.templateId, templateTitle: t.title.slice(0, 200), templateUpdatedAt: t.updatedAt,
    signerRoles: t.signerRoles, signers: input.signers, attachedAt: new Date().toISOString() };
  return db.transaction(async (tx): Promise<Done<{ setting: ServiceFormSetting }>> => {
    // Turned off while the template was being read: nothing is attached to a service that is no longer on.
    if (!(await stillOn(tx, signing.key))) return { ok: false, errors: [SETUP_FIRST] };
    const [r] = await tx.select().from(requirement).where(eq(requirement.id, requirementId)).for("update");
    if (!r || r.kind !== "form") return { ok: false, errors: [GONE] };
    await tx.update(requirement).set({ form: setting, updatedAt: new Date() }).where(eq(requirement.id, r.id));
    await writeAudit({ actor: o.actor, action: "season.requirement.form.attach", permission: o.permission, targetType: "requirement", targetId: r.id, ip: o.ip,
      before: { title: r.title, form: settingFacts(r.form ?? null) }, after: { title: r.title, form: settingFacts(setting) } }, tx);
    return { ok: true, setting };
  });
}
