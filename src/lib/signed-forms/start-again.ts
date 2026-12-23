// Staff only: starting a form that isn't complete again (v1 spec §9.2, verification 1a "Rejection is a state" and
// section 6 "Withdrawing a document"). Its document is withdrawn (deleted while nobody has signed it, cancelled once
// someone has; a completed one is never touched), and the request goes back to not opened, so the next open makes a
// new document. A form signed in the portal has no document: its signatures are kept, ended, and the family signs the
// form's words as they are now. A form declined in a service that is off since is freed without asking it: the declined
// document stays there. The reason is kept for staff, in the audit row; the parent reads only that the form is ready to sign.
import "server-only";
import { and, eq, ne } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { requirement, signatureRequest } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { NO_DOCUMENT, claim, readAndStore, release, requestRecords } from "@/lib/forms/requests";
import { canBeSigned } from "@/lib/forms/how";
import { serviceName, signingReady, stillOn } from "@/lib/forms/service";
import { endSignatures } from "@/lib/forms/words";
import { isUuid } from "@/lib/seasons/ids";
import { signingProvider } from "@/plugins";
import { RESTART_HERE, RESTART_THERE, restartPlan, type RestartReason } from "./rules";

type Op = { actor: Actor; ip: string | null; permission?: string };
type Done = { ok: true; message: string } | { ok: false; errors: string[] };
export const NOTE_MAX = 500;
const CHANGED = "This form changed while it was being started again. Reload the page to see where it stands.";
const GONE = "That form isn't there any more. Reload the page.";

export async function startRequestAgain(requestId: unknown, reason: unknown, rawNote: unknown, op: Op, now: Date = new Date()): Promise<Done> {
  if (!isUuid(requestId)) return { ok: false, errors: [GONE] };
  if (typeof reason !== "string" || ![...RESTART_HERE, ...RESTART_THERE].includes(reason as RestartReason)) return { ok: false, errors: ["Choose why it is being started again."] };
  const note = typeof rawNote === "string" ? rawNote.trim() : "";
  if (note.length > NOTE_MAX) return { ok: false, errors: [`Keep the note under ${NOTE_MAX} characters.`] };
  const [stored] = await db.select().from(signatureRequest).where(eq(signatureRequest.id, requestId));
  if (!stored) return { ok: false, errors: [GONE] };
  const first = restartPlan(stored, reason as RestartReason, now, serviceName(stored.signedIn));
  if (!first.ok) return { ok: false, errors: [first.why] };
  if (stored.signedIn === "portal") return startHereAgain(stored.id, reason as RestartReason, note, op, now);
  const there = serviceName(stored.signedIn);
  if (stored.state === "declined" && (await signingProvider())?.key !== stored.signedIn) return freeDeclined(stored.id, reason as RestartReason, note, op, now);
  const signing = await signingReady();
  if (!signing || signing.key !== stored.signedIn) return { ok: false, errors: [`${there} isn't connected, so the document there can't be withdrawn. An Admin can connect it under Settings, Integrations.`] };
  // What the service says now, not what the portal last stored: a guardian may have signed, or the form been sealed,
  // since the last read. A form found complete is stored as such (its evidence is then owed) and never withdrawn.
  // Read before the claim: a held request is left alone by every reader, this one included.
  const read = await readAndStore(stored, signing, { actor: op.actor, ip: op.ip });
  if (!read.ok && read.code !== "not_found") return { ok: false, errors: [`${there} couldn't be reached just now, so nothing was changed. Please try again in a few minutes.`] };
  const row = read.row;
  const plan = restartPlan(row, reason as RestartReason, now, there);
  if (!plan.ok) return { ok: false, errors: [plan.why] };
  // Held while the document is withdrawn: no parent's open can make or read it in the meantime.
  if (!(await claim(row.id, now))) return { ok: false, errors: ["Someone is opening this form right now. Try again in a minute."] };
  try {
    const documentId = row.documentId!;
    const withdrawn = await signing.service.withdraw(documentId, plan.withdraw === "cancel" ? "cancel" : "delete", { reason: "Started again by the club" });
    // Already gone from the service is what "gone" means; anything else leaves the request as it was.
    if (!withdrawn.ok && withdrawn.code !== "not_found") return { ok: false, errors: [`${there} couldn't withdraw the document just now, so nothing was changed. Please try again in a few minutes.`] };
    const done = await db.transaction(async (tx) => {
      const cleared = await tx.update(signatureRequest).set({ ...NO_DOCUMENT, evidenceOwed: false, evidenceTries: 0, evidenceError: null, evidenceNextAt: null, updatedAt: new Date() })
        .where(and(eq(signatureRequest.id, row.id), eq(signatureRequest.documentId, documentId), ne(signatureRequest.state, "complete"))).returning({ id: signatureRequest.id });
      if (cleared.length === 0) return false;
      await writeAudit({ actor: op.actor, action: "forms.request.restart", permission: op.permission, targetType: "signature_request", targetId: row.id, ip: op.ip,
        before: { state: row.state, signedIn: row.signedIn, documentId, documentStatus: row.documentStatus, signers: row.signers.map((s) => ({ parentId: s.parentId || null, name: s.name, signedAt: s.signedAt })),
          allSignedAt: row.allSignedAt?.toISOString() ?? null, ...requestRecords(row) },
        after: { state: "not_opened", reason, note: note || null, withdrawn: withdrawn.ok ? plan.withdraw : "already_gone" } }, tx);
      return true;
    });
    return done ? { ok: true, message: "Started again. The family can sign it from their Forms page; the next open makes a new document." }
      : { ok: false, errors: [CHANGED] };
  } finally {
    await release(row.id);
  }
}

/**
 * A form declined in a service that is off since: nobody can sign the declined document, and nothing may be asked of the
 * service, so the request is freed and the document left there. Refused if the service came on in the meantime.
 */
async function freeDeclined(requestId: string, reason: RestartReason, note: string, op: Op, now: Date): Promise<Done> {
  const signing = await signingReady();
  return db.transaction(async (tx): Promise<Done> => {
    const [seen] = await tx.select({ signedIn: signatureRequest.signedIn }).from(signatureRequest).where(eq(signatureRequest.id, requestId));
    // The setting's row before the request's, as everything that takes both does.
    if (!seen?.signedIn || (await stillOn(tx, seen.signedIn))) return { ok: false, errors: [CHANGED] };
    const [row] = await tx.select().from(signatureRequest).where(eq(signatureRequest.id, requestId)).for("update");
    if (!row || row.state !== "declined" || row.signedIn !== seen.signedIn || !restartPlan(row, reason, now, "").ok) return { ok: false, errors: [CHANGED] };
    await tx.update(signatureRequest).set({ ...NO_DOCUMENT, updatedAt: now }).where(eq(signatureRequest.id, row.id));
    await writeAudit({ actor: op.actor, action: "forms.request.restart", permission: op.permission, targetType: "signature_request", targetId: row.id, ip: op.ip,
      before: { state: row.state, signedIn: row.signedIn, documentId: row.documentId, documentStatus: row.documentStatus, signers: row.signers.map((s) => ({ parentId: s.parentId || null, name: s.name, signedAt: s.signedAt })), ...requestRecords(row) },
      after: { state: "not_opened", reason, note: note || null, withdrawn: "left_there" } }, tx);
    const [asked] = await tx.select({ form: requirement.form }).from(requirement).where(eq(requirement.id, row.requirementId));
    return { ok: true, message: canBeSigned(asked?.form, signing) ? "Started again. The family can sign it from their Forms page."
      : "Started again. The family can sign once staff write the form in the portal, under Seasons." };
  });
}

/** The same for a form signed in the portal, in one transaction: a guardian signing at this moment is waited for, and then counts. */
async function startHereAgain(requestId: string, reason: RestartReason, note: string, op: Op, now: Date): Promise<Done> {
  return db.transaction(async (tx): Promise<Done> => {
    const [row] = await tx.select().from(signatureRequest).where(eq(signatureRequest.id, requestId)).for("update");
    if (!row || row.signedIn !== "portal") return { ok: false, errors: [CHANGED] };
    const plan = restartPlan(row, reason, now, "");
    if (!plan.ok) return { ok: false, errors: [plan.why] };
    await endSignatures(tx, row.id, now);
    await tx.update(signatureRequest).set({ ...NO_DOCUMENT, updatedAt: now }).where(eq(signatureRequest.id, row.id));
    await writeAudit({ actor: op.actor, action: "forms.request.restart", permission: op.permission, targetType: "signature_request", targetId: row.id, ip: op.ip,
      before: { state: row.state, signedIn: row.signedIn, signers: row.signers.map((s) => ({ parentId: s.parentId, name: s.name, signedAt: s.signedAt })), ...requestRecords(row) },
      after: { state: "not_opened", reason, note: note || null } }, tx);
    return { ok: true, message: "Started again. The family can sign it from their Forms page." };
  });
}
