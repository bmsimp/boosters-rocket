// A guardian signs a form in the portal itself (docs/superpowers/specs/2026-12-21-signing-design.md, section 2): they
// read its words on the form's page, type their name and press Sign this form. No service is asked anything.
//
// Privacy: the request is found within the session's family (findMyForm()), who signs comes from the session alone,
// and everything is checked again under locks in the one transaction that stores the signature. It imports no
// staff-only module: tests/integration/page-guards.test.ts scans this folder.
import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { formSignature, requirement, signatureRequest, type RequestSigner } from "@/lib/db/schema";
import type { ParentCtx } from "@/lib/guards";
import { writeAudit } from "@/lib/audit/log";
import { RECORDS_LOCK } from "@/lib/families/records-lock";
import { pgCode, worthAnotherTry } from "@/lib/parents/email-address";
import { parentActor } from "@/lib/parents/sessions";
import { isUuid } from "@/lib/seasons/ids";
import { getClubSettings } from "@/lib/settings/club";
import { hasConsent } from "./consent";
import { familyGuardians, goneSigners } from "./guardians";
import { signedHere } from "./how";
import { findMyForm } from "./my-forms";
import { storePortalRecord } from "./portal-record";
import { isHeld, requestRecords } from "./requests";
import { NOT_YOUR_FORM, mayAsk, type FormActionResult } from "./signing";
import { readable, versionToSign } from "./words";
import { NAME_EMPTY, NAME_LONG, TYPED_NAME_MAX, cleanTypedName } from "./typed-name";

/** Said above the new words when the ones a guardian read are no longer the ones to sign. */
export const CHANGED_WHILE_READING = "You haven't signed yet. The club changed this form while you were reading, so please read it again and then sign.";
const TOO_OFTEN = "We couldn't take your signature just now. Please try again in a few minutes.";
const NOT_WAITING = "This form is waiting for another guardian to sign, so there's nothing for you to sign.";
const AGREE_FIRST = "Please agree to sign electronically first. Then you can read the form and sign it.";

/** `changed`: nothing was signed because the words, or how the form is signed, changed since the page was drawn; the page draws itself again. */
export type SignResult = FormActionResult & { changed?: boolean };

/**
 * Signs one form of the session's family for the signed-in guardian: `versionId` is the version of the words that was
 * on their screen, and `typedName` what they typed, kept beside the name on file whether or not the two match. One
 * transaction stores the signature, the request's state, the audit rows and, with the last signature, the record. A
 * second press changes nothing.
 *
 * The locks, in the order every other writer takes them (src/lib/parents/sessions.ts, "deadlock"): each guardian who
 * could sign, and their guardian row, FOR SHARE (goneSigners(): a block or a remove waits for this, then starts the
 * form again, or is seen here); the records lock, shared (a student's move and a link's write hold it exclusively, and
 * so does a roster read for as long as QuickBooks takes to answer, so the wait has a limit); the requirement FOR SHARE
 * (staff saving new words, or removing it, wait); then the request FOR UPDATE (two guardians signing at once take turns).
 */
export async function signMyForm(ctx: ParentCtx, requestId: unknown, versionId: unknown, typedName: unknown, userAgent: string | null): Promise<SignResult> {
  try {
    return await signOnce(ctx, requestId, versionId, typedName, userAgent);
  } catch (e) {
    // A lock not had in time, or a deadlock Postgres broke: nothing was signed, and pressing again is all there is to do.
    if (pgCode(e) === "55P03" || worthAnotherTry(e)) return { ok: false, errors: [TOO_OFTEN] };
    throw e;
  }
}

async function signOnce(ctx: ParentCtx, requestId: unknown, versionId: unknown, typedName: unknown, userAgent: string | null): Promise<SignResult> {
  const form = await findMyForm(ctx, requestId);
  if (!form || !isUuid(versionId)) return NOT_YOUR_FORM;
  const typed = cleanTypedName(typedName);
  if (typed === "") return { ok: false, errors: [NAME_EMPTY] };
  if (typed.length > TYPED_NAME_MAX) return { ok: false, errors: [NAME_LONG] };
  if (!(await mayAsk(ctx, form.row))) return { ok: false, errors: [TOO_OFTEN] };
  const { name: club } = await getClubSettings();
  const actor = parentActor({ id: ctx.parentId, email: ctx.email });

  return db.transaction(async (tx): Promise<SignResult> => {
    await tx.execute(sql`set local lock_timeout = '10s'`);
    const family = await familyGuardians(form.familyId, tx);
    const gone = await goneSigners(tx, form.familyId, [ctx.parentId, ...family.map((g) => g.parentId)]);
    await tx.execute(sql`select pg_advisory_xact_lock_shared(${RECORDS_LOCK})`);
    const guardians = family.filter((g) => !gone.includes(g.parentId));
    const me = guardians.find((g) => g.parentId === ctx.parentId);
    if (!me) return NOT_YOUR_FORM;
    const [r] = await tx.select({ title: requirement.title, form: requirement.form }).from(requirement).where(eq(requirement.id, form.row.requirementId)).for("share");
    const [row] = await tx.select().from(signatureRequest).where(and(eq(signatureRequest.id, form.row.id), eq(signatureRequest.familyId, form.familyId))).for("update");
    if (!r || !row) return NOT_YOUR_FORM;

    const mine = row.signers.find((s) => s.parentId === ctx.parentId);
    if (row.state === "complete" || (row.signedIn === "portal" && mine && mine.signedAt !== null)) return { ok: true, message: "This form is already signed." };
    const begun = row.signedIn === "portal";
    // Its document in the signing service is out, or being made, or staff chose the service for it since the page was drawn.
    if (!begun && (row.documentId !== null || row.state !== "not_opened" || isHeld(row) || !signedHere(r.form))) return { ok: false, errors: [CHANGED_WHILE_READING], changed: true };
    if (begun && !mine) return { ok: false, errors: [NOT_WAITING] };
    if (!(await hasConsent(row.id, ctx.parentId, tx))) return { ok: false, errors: [AGREE_FIRST] };
    const version = await versionToSign(row, tx);
    if (!version || version.id !== versionId || !readable(version.body)) return { ok: false, errors: [CHANGED_WHILE_READING], changed: true };

    // Who must sign is settled by the first signature: this guardian alone, or every guardian the family has at this moment.
    const mode = begun ? row.signersMode : signedHere(r.form) ? r.form.signers : "any";
    const waitingFor: RequestSigner[] = begun ? row.signers
      : [me, ...(mode === "every" ? guardians.filter((g) => g.parentId !== me.parentId) : [])].map((g) => ({ parentId: g.parentId, recipientId: null, name: g.name, email: g.email, signedAt: null }));
    const now = new Date();
    const signers = waitingFor.map((s) => (s.parentId === me.parentId ? { ...s, name: me.name, email: me.email, signedAt: now.toISOString() } : s));
    const complete = signers.every((s) => s.signedAt !== null);
    await tx.insert(formSignature).values({ requestId: row.id, parentId: me.parentId, versionId: version.id, formTitle: r.title, typedName: typed, name: me.name, email: me.email,
      signedAt: now, ip: ctx.ip, userAgent: userAgent?.slice(0, 300) ?? null });
    const [after] = await tx.update(signatureRequest).set({ signedIn: "portal", state: complete ? "complete" : "waiting", signersMode: mode, subjectName: begun ? row.subjectName : form.subject.name, signers, preparingAt: null,
      allSignedAt: complete ? now : null, completedAt: complete ? now : null, updatedAt: now }).where(eq(signatureRequest.id, row.id)).returning();
    await writeAudit({ actor, action: "form.sign", targetType: "signature_request", targetId: row.id, ip: ctx.ip,
      after: { requirementId: row.requirementId, title: r.title, ...requestRecords(row), versionId: version.id, version: version.n, sha256: version.sha256, name: me.name, typedName: typed, email: me.email } }, tx);
    if (after!.state !== row.state) await writeAudit({ actor, action: "form.state.change", targetType: "signature_request", targetId: row.id, ip: ctx.ip,
      before: { state: row.state }, after: { state: after!.state, signedIn: "portal", ...requestRecords(row), requirementId: row.requirementId } }, tx);
    if (complete) await storePortalRecord(tx, after!, version, club, { actor, ip: ctx.ip }, now);
    return { ok: true, message: complete ? "Signed." : "Thank you, you've signed." };
  });
}
