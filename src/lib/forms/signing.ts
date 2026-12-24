// A guardian opens a form, agrees to sign electronically, and signs it: on the page itself, when it is signed in the
// portal (./sign-here.ts takes the signature), or in the frame of the signing service that is on (v1 spec §9.2; the
// slot `signing.service`, src/plugins/types.ts).
//
// Privacy: every function here takes the session's ParentCtx and a form found by findMyForm(ctx, id), which looks the
// id up within the session's family. A guardian's signing place holds a credential: it is read from the service each
// time, never stored, and handed only to the signed-in guardian it is for, after their consent (v1 spec §12, invariant
// 5). It imports no staff-only module: tests/integration/page-guards.test.ts scans this folder.
import "server-only";
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { parent, signatureRequest, type ServiceFormSetting, type RequestSigner } from "@/lib/db/schema";
import type { ParentCtx } from "@/lib/guards";
import type { MessageBody } from "@/lib/messages/body";
import { writeAudit } from "@/lib/audit/log";
import { parentActor } from "@/lib/parents/sessions";
import { takeRateLimit } from "@/lib/parents/rate-limit";
import { getClubSettings } from "@/lib/settings/club";
import type { SigningMade, SigningPlace, SigningReading } from "@/plugins/types";
import { hasConsent, recordConsent } from "./consent";
import { familyGuardians, goneSigners } from "./guardians";
import { canBeSigned, serviceOf, signedHere, templateOf } from "./how";
import { findMyForm, type MyForm } from "./my-forms";
import { NO_DOCUMENT, claim, holdsSignature, isHeld, readAndStore, release, requestRecords, signedWithin, whenReleased, type RequestRow } from "./requests";
import { signingReady, stillOn, type Signing } from "./service";
import { signersFor, stillRight, wordsFor, type SignerIdentity } from "./states";
import { leaveToWithdraw } from "./withdrawals";
import { readable, versionToSign, wordsOf } from "./words";

const PAGE = { page: true } as const;
const TITLE_MAX = 200;

/** What the form page shows, beyond the form's name and who it is for. */
export type FormStep =
  /** The club hasn't set forms up, or this form has no usable template yet. */
  | { kind: "not_ready" }
  /** This guardian hasn't agreed to sign electronically yet. Nothing has been made or read for them. */
  | { kind: "consent" }
  /** Their turn, on a form signed in the portal: the words to read and sign, and which version of them these are. */
  | { kind: "read"; versionId: string; body: MessageBody }
  /** Their turn: the service's signing frame, at an address that is this guardian's own. */
  | { kind: "sign"; place: SigningPlace }
  /** Someone else's signature is still needed: this guardian has signed, or the form wasn't made for them. */
  | { kind: "waiting"; signedByYou: boolean }
  /** Everyone has signed; the service is still making the sealed copy. */
  | { kind: "sealing" }
  | { kind: "complete"; signedByYou: boolean }
  /** A guardian declined it. `canRestart`: forms are set up, so it can be started again. */
  | { kind: "declined"; canRestart: boolean }
  /** The service can't be asked right now, the form is being made by another open, or it was opened too often. The same words whatever the cause. */
  | { kind: "unavailable" };

export type FormView = {
  step: FormStep;
  /** Signed, or to be signed, in the portal itself: no copy is ever being finished or filed. */
  here: boolean;
  /** The state in words, as the Forms list and Home show it. */
  words: string;
  /** Who the document was made for: the family's own guardians, by name. Empty until there is a document. */
  signers: { name: string; signed: boolean; you: boolean }[];
};

const viewOf = (ctx: ParentCtx, row: RequestRow, step: FormStep): FormView => ({
  step, here: row.signedIn === "portal" || step.kind === "read", words: wordsFor(row.state, row.signers, ctx.parentId),
  signers: row.signers.map((s) => ({ name: s.name, signed: s.signedAt !== null, you: s.parentId === ctx.parentId })),
});

type Made = { ok: true } | { ok: false; reason: "template" | "service" };

/**
 * Makes the document for a request that has none, in the signing service: the names filled in, the guardians as its
 * signers, the club's time zone, and the request's own id on it (`makeDocument()` in the slot says the rest). The caller
 * holds the request (claim()). The document's id is stored as soon as the service gives it; one the portal can't keep
 * is withdrawn again, nobody having signed it.
 */
async function makeDocument(ctx: ParentCtx, signing: Signing, form: MyForm, setting: ServiceFormSetting, signers: SignerIdentity[]): Promise<Made> {
  const { row } = form;
  const chosen = signers.slice(0, setting.signerRoles);
  const club = await getClubSettings();
  let begun: string | null = null;
  const forget = async (): Promise<Made> => {
    if (begun) await db.update(signatureRequest).set({ ...NO_DOCUMENT, updatedAt: new Date() }).where(and(eq(signatureRequest.id, row.id), eq(signatureRequest.documentId, begun)));
    return { ok: false, reason: "service" };
  };
  const made = await signing.service.makeDocument({
    requestId: row.id, templateId: setting.templateId, signerRoles: setting.signerRoles, appliesTo: form.appliesTo,
    title: `${form.line.title} - ${form.subject.name}`.slice(0, TITLE_MAX), subjectName: form.subject.name, signers: chosen.map((s) => ({ name: s.name, email: s.email })), timeZone: club.timeZone,
    // Stored at once: from here on the document can be found again, whatever happens next. Only while the service is on
    // and this open still holds the request, though: one that stalled may find the form signed in the portal since.
    started: (documentId) => db.transaction(async (tx) => {
      if (!(await stillOn(tx, signing.key))) return false;
      const [held] = await tx.update(signatureRequest).set({ signedIn: signing.key, documentId, documentStatus: null, updatedAt: new Date() })
        .where(and(eq(signatureRequest.id, row.id), isNotNull(signatureRequest.preparingAt), sql`${signatureRequest.signedIn} is distinct from 'portal'`)).returning({ id: signatureRequest.id });
      if (held) begun = documentId;
      return held !== undefined;
    }),
  }, PAGE);
  if (made.kind === "refused") return made.why === "template" ? { ok: false, reason: "template" } : forget();
  if (made.kind === "found") return takeUp(ctx, signing, form, made);

  const { documentId } = made;
  const people: RequestSigner[] = chosen.map((s, i) => ({ parentId: s.parentId, recipientId: made.recipientIds[i]!, name: s.name, email: s.email, signedAt: null }));
  const now = new Date();
  const stored = await db.transaction(async (tx) => {
    if (!(await stillOn(tx, signing.key))) return false;
    // A signer removed or blocked while the document was being made never gets it: nothing is stored, and it is undone
    // (deleted in the service, nobody having signed it) as any failed open is.
    if ((await goneSigners(tx, form.familyId, people.map((s) => s.parentId))).length > 0) return false;
    // The document's id is written again, and only while this open still holds the request: a request is never left waiting with no document.
    const [kept] = await tx.update(signatureRequest).set({ state: "waiting", signedIn: signing.key, documentId, documentStatus: made.status, templateId: setting.templateId, templateUpdatedAt: new Date(made.templateUpdatedAt), signersMode: setting.signers,
      subjectName: form.subject.name, signers: people, documentCreatedAt: now, checkedAt: now, allSignedAt: null, sealAskedAt: null, completedAt: null, declinedAt: null, updatedAt: now })
      .where(and(eq(signatureRequest.id, row.id), isNotNull(signatureRequest.preparingAt))).returning({ id: signatureRequest.id });
    if (!kept) return false;
    await writeAudit({ actor: parentActor({ id: ctx.parentId, email: ctx.email }), action: "form.document.create", targetType: "signature_request", targetId: row.id, ip: ctx.ip,
      after: { signedIn: signing.key, documentId, templateId: setting.templateId, templateUpdatedAt: made.templateUpdatedAt, signers: setting.signers, ...requestRecords(row),
        subjectName: form.subject.name, madeFor: people.map((s) => ({ parentId: s.parentId, name: s.name, email: s.email })) } }, tx);
    return true;
  });
  if (stored) return { ok: true };
  await signing.service.withdraw(documentId, "delete", { ...PAGE, reason: "The club's portal couldn't keep it" });
  return forget();
}

/**
 * Takes up a document of this request that holds a signature, or is complete, which the request no longer points at
 * (it was reset while the service could not be read properly). Its signers are matched to portal people by address,
 * as the portal made them; the state is then read from the service like at any other open. The caller holds the request.
 * One signed by guardians who aren't all this family's (its student moved here since) is never taken up unfinished: this
 * family signs its own, as formsForMovedStudent() has it. A complete one still counts for the student.
 */
async function takeUp(ctx: ParentCtx, signing: Signing, form: MyForm, found: Extract<SigningMade, { kind: "found" }>): Promise<Made> {
  const { row } = form, { documentId } = found;
  const emails = found.signers.map((r) => r.email.toLowerCase());
  const people = emails.length === 0 ? [] : await db.select({ id: parent.id, email: parent.email }).from(parent).where(inArray(parent.email, emails));
  const signers: RequestSigner[] = found.signers.map((r) => ({ parentId: people.find((p) => p.email === r.email.toLowerCase())?.id ?? "", recipientId: r.recipientId, name: r.name, email: r.email, signedAt: null }));
  const now = new Date();
  // The guardians it still waits for (a complete one waits for nobody): each must still be able to sign for the family.
  const waitingOn = found.complete ? [] : signers.filter((s, i) => s.parentId !== "" && !found.signers[i]!.signed).map((s) => s.parentId);
  const theirs = !found.complete && !(await signedWithin(form.familyId, signers));
  return db.transaction(async (tx) => {
    if (!(await stillOn(tx, signing.key))) return { ok: false, reason: "service" } as const;
    const gone = await goneSigners(tx, form.familyId, waitingOn);
    if (theirs || gone.length > 0) {
      // Never taken up: it is withdrawn by the worker (cancelled, as it holds a signature), as formsForGoneSigner() does
      // for a document the request still points at, and the request stays not opened, to be made again.
      await leaveToWithdraw(tx, { signedIn: signing.key, documentId, anySigned: true, reason: gone.length > 0 ? "signer_gone" : "student_moved" });
      await writeAudit({ actor: parentActor({ id: ctx.parentId, email: ctx.email }), action: "forms.request.signer_gone", targetType: "signature_request", targetId: row.id, ip: ctx.ip,
        before: { state: row.state, signedIn: signing.key, documentId }, after: { state: "not_opened", parentIds: gone, ...requestRecords(row), reason: gone.length > 0 ? "gone_before_taken_up" : "another_familys", withdraw: "cancel" } }, tx);
      return { ok: false, reason: "service" } as const;
    }
    const [kept] = await tx.update(signatureRequest).set({ ...NO_DOCUMENT, state: "waiting", signedIn: signing.key, documentId, documentStatus: found.status, subjectName: form.subject.name, signers,
      documentCreatedAt: now, checkedAt: null, updatedAt: now })
      .where(and(eq(signatureRequest.id, row.id), isNull(signatureRequest.documentId), isNotNull(signatureRequest.preparingAt))).returning({ id: signatureRequest.id });
    if (!kept) return { ok: false, reason: "service" } as const;
    await writeAudit({ actor: parentActor({ id: ctx.parentId, email: ctx.email }), action: "form.document.recover", targetType: "signature_request", targetId: row.id, ip: ctx.ip,
      after: { signedIn: signing.key, documentId, documentStatus: found.status, ...requestRecords(row), madeFor: signers.map((s) => ({ parentId: s.parentId || null, name: s.name, email: s.email })) } }, tx);
    return { ok: true } as const;
  });
}

/**
 * Each open of a form, and each check of one, asks the signing service once, and a service counts every call the portal makes
 * against one limit: so they are counted per person (RATE_LIMITS), and with them each press of Sign this form. The first refusal of a full window is audited.
 */
export async function mayAsk(ctx: ParentCtx, row: RequestRow): Promise<boolean> {
  const take = await takeRateLimit("form_open_parent", ctx.parentId);
  if (take === "first_refusal") await writeAudit({ actor: parentActor({ id: ctx.parentId, email: ctx.email }), action: "form.open.refused", targetType: "signature_request", targetId: row.id, after: { code: "rate_limited" }, ip: ctx.ip });
  return take === "taken";
}

/** Withdraws a document nobody has signed, because it is no longer the right one, and records why. */
async function withdraw(ctx: ParentCtx, signing: Signing, row: RequestRow, reason: string): Promise<boolean> {
  const gone = await signing.service.withdraw(row.documentId!, "delete", { ...PAGE, reason });
  if (!gone.ok && gone.code !== "not_found") return false;
  await db.transaction(async (tx) => {
    await tx.update(signatureRequest).set({ ...NO_DOCUMENT, updatedAt: new Date() }).where(and(eq(signatureRequest.id, row.id), eq(signatureRequest.documentId, row.documentId!)));
    await writeAudit({ actor: parentActor({ id: ctx.parentId, email: ctx.email }), action: "form.document.withdraw", targetType: "signature_request", targetId: row.id, ip: ctx.ip,
      before: { documentId: row.documentId, madeFor: row.signers.map((s) => ({ parentId: s.parentId, name: s.name })), subjectName: row.subjectName }, after: { reason } }, tx);
  });
  return true;
}

/** The step for a request as it stands after a reading, for this guardian. The signing place comes from `reading`, made just now. */
function stepFor(ctx: ParentCtx, row: RequestRow, reading: SigningReading | null): FormStep {
  if (row.state === "complete") return { kind: "complete", signedByYou: signedBy(ctx, row) };
  if (row.state === "declined") return { kind: "declined", canRestart: true };
  if (row.state === "signed") return { kind: "sealing" };
  if (row.state !== "waiting" || !reading) return { kind: "unavailable" };
  const mine = row.signers.find((s) => s.parentId === ctx.parentId);
  if (!mine) return { kind: "waiting", signedByYou: false };
  if (mine.signedAt !== null) return { kind: "waiting", signedByYou: true };
  // The place goes only to its own signer: the one the portal made for this signed-in person, on this request's own
  // document, still named and addressed as the portal made it.
  const place = mine.recipientId === null ? null : reading.signingPlace({ recipientId: mine.recipientId, name: mine.name, email: mine.email });
  return place ? { kind: "sign", place } : { kind: "unavailable" };
}

/**
 * The view for a step. Handing a guardian their signing frame gives out a credential, so it is audited each time
 * (spec §9.4): which signed-in guardian, from which address, was given which recipient of which document. A
 * service knows a signer only by an email address; these rows are what ties a signature to a signed-in guardian.
 */
async function shown(ctx: ParentCtx, row: RequestRow, step: FormStep): Promise<FormView> {
  if (step.kind === "sign") {
    const mine = row.signers.find((s) => s.parentId === ctx.parentId)!;
    await writeAudit({ actor: parentActor({ id: ctx.parentId, email: ctx.email }), action: "form.sign.open", targetType: "signature_request", targetId: row.id, ip: ctx.ip,
      after: { documentId: row.documentId, recipientId: mine.recipientId, parentId: ctx.parentId, name: mine.name, email: mine.email, ...requestRecords(row) } });
  }
  const view = viewOf(ctx, row, step);
  // Who signed a form for another family, before its student moved here, is that family's (signedWithin()).
  return step.kind !== "complete" || (await signedWithin(ctx.familyId, row.signers)) ? view : { ...view, signers: [] };
}

/**
 * Opens a form for the signed-in guardian: what the form page shows. Nothing is read from the signing service or made there
 * until this guardian has agreed to sign electronically. Then the document is read (or made, on the first open), and
 * when it is this guardian's turn the answer holds their own signing place.
 */
export async function openMyForm(ctx: ParentCtx, form: MyForm): Promise<FormView> {
  return open(ctx, form, true);
}

async function open(ctx: ParentCtx, form: MyForm, mayWait: boolean): Promise<FormView> {
  let { row } = form;
  // Finished one way or the other: what the portal last stored is all there is to say, and the service isn't asked.
  // A form signed by another family's guardians before its student moved here says only that it is signed: who signed
  // it is that family's (signedWithin()).
  if (row.state === "complete") {
    const view = viewOf(ctx, row, { kind: "complete", signedByYou: signedBy(ctx, row) });
    return (await signedWithin(form.familyId, row.signers)) ? view : { ...view, signers: [] };
  }
  const signing = await signingReady();
  if (row.state === "declined") return viewOf(ctx, row, { kind: "declined", canRestart: canBeSigned(form.setting, signing) });
  if (row.signedIn === "portal") return openHere(ctx, form, row);
  if (signedHere(form.setting)) {
    if (row.documentId === null) return isHeld(row) ? afterTheHold(ctx, form, row, mayWait) : openHere(ctx, form, row);
    // Staff chose the portal for a form whose document in the signing service is still out: signed there by anyone, it is
    // finished there; signed by nobody, it is withdrawn, and signed here.
    const settled = await leaveService(ctx, row, signing);
    if (settled === null) return viewOf(ctx, row, { kind: "unavailable" });
    if (settled.documentId === null) return openHere(ctx, form, settled);
    row = settled;
  }
  // Null only for a form staff moved to the portal after someone signed its document, which is read and never made again.
  const setting = templateOf(form.setting);
  // No service is on and connected, or the form's template is in another one.
  if (!signing || !form.setting || (setting && serviceOf(setting) !== signing.key)) return viewOf(ctx, row, { kind: "not_ready" });
  if (!(await hasConsent(row.id, ctx.parentId))) {
    // Nothing is asked of a guardian a signed form doesn't wait for: everyone has signed, or someone has and it isn't
    // waiting for them. What the portal last stored is said, and the service isn't asked.
    const mine = row.signers.find((s) => s.parentId === ctx.parentId);
    if (row.state === "signed") return viewOf(ctx, row, { kind: "sealing" });
    if (row.state === "waiting" && holdsSignature(row) && (!mine || mine.signedAt !== null)) return viewOf(ctx, row, { kind: "waiting", signedByYou: mine !== undefined });
    return viewOf(ctx, row, { kind: "consent" });
  }
  const actor = { actor: parentActor({ id: ctx.parentId, email: ctx.email }), ip: ctx.ip };
  if (!(await mayAsk(ctx, row))) return viewOf(ctx, row, { kind: "unavailable" });

  const guardians = await familyGuardians(form.familyId);
  // Only a guardian of the family at this moment signs: one removed or blocked since their session began gets the same
  // words as any refusal, and no token. The store checks it again, under locks a remove and a block wait for.
  const viewer = guardians.find((g) => g.parentId === ctx.parentId);
  if (!viewer) return viewOf(ctx, row, { kind: "unavailable" });

  if (row.documentId !== null) {
    const read = await readAndStore(row, signing, { ...actor, ...PAGE });
    if (!read.ok) return isHeld(read.row) ? afterTheHold(ctx, form, row, mayWait) : viewOf(ctx, row, { kind: "unavailable" });
    row = read.row;
    // Once anyone has signed, the document is left alone, whoever is on it and whatever has changed since.
    if (row.documentId !== null && (read.reading?.anySigned || row.state !== "waiting")) return shown(ctx, row, stepFor(ctx, row, read.reading));
    const right = row.documentId !== null && setting !== null && stillRight(
      { templateId: row.templateId, templateUpdatedAt: row.templateUpdatedAt?.getTime() ?? null, mode: row.signersMode, subjectName: row.subjectName, signers: row.signers },
      { templateId: setting.templateId, templateUpdatedAt: new Date(setting.templateUpdatedAt).getTime(), mode: setting.signers, roles: setting.signerRoles, subjectName: form.subject.name, viewer, guardians });
    if (right) return shown(ctx, row, stepFor(ctx, row, read.reading));
  }

  if (setting === null) return viewOf(ctx, row, { kind: "unavailable" });

  // No document, or one nobody has signed that is no longer the right one: withdraw it and make it again.
  if (!(await claim(row.id))) return afterTheHold(ctx, form, row, mayWait);
  try {
    if (row.documentId !== null) {
      const why = row.signers.some((s) => s.parentId === ctx.parentId) ? "The names, the guardians or the template changed before anyone signed" : "Another guardian opened it before anyone signed";
      if (!(await withdraw(ctx, signing, row, why))) return viewOf(ctx, row, { kind: "unavailable" });
    }
    const made = await makeDocument(ctx, signing, { ...form, row }, setting, signersFor(setting.signers, setting.signerRoles, viewer, guardians));
    const [fresh] = await db.select().from(signatureRequest).where(eq(signatureRequest.id, row.id));
    row = fresh ?? row;
    if (!made.ok) return viewOf(ctx, row, { kind: made.reason === "template" ? "not_ready" : "unavailable" });
  } finally {
    await release(row.id);
  }
  // The signing place is read from the service like at any other open, not kept from the call that made the document.
  const read = await readAndStore(row, signing, { ...actor, ...PAGE });
  if (!read.ok) return viewOf(ctx, row, { kind: "unavailable" });
  return shown(ctx, read.row, stepFor(ctx, read.row, read.reading));
}

const signedBy = (ctx: ParentCtx, row: RequestRow): boolean => row.signers.some((s) => s.parentId === ctx.parentId && s.signedAt !== null);

/**
 * A form signed in the portal, for this guardian: the consent first, then the words, unless they have signed or it
 * waits for someone else. Nothing is written, and no service is asked.
 */
async function openHere(ctx: ParentCtx, form: MyForm, row: RequestRow): Promise<FormView> {
  const mine = row.signers.find((s) => s.parentId === ctx.parentId);
  if (row.state === "waiting" && (!mine || mine.signedAt !== null)) return viewOf(ctx, row, { kind: "waiting", signedByYou: mine !== undefined });
  if (!(await hasConsent(row.id, ctx.parentId))) return viewOf(ctx, row, { kind: "consent" });
  if (!(await familyGuardians(form.familyId)).some((g) => g.parentId === ctx.parentId)) return viewOf(ctx, row, { kind: "unavailable" });
  const version = await versionToSign(row);
  return viewOf(ctx, row, version && readable(version.body) ? { kind: "read", versionId: version.id, body: wordsOf(version.body) } : { kind: "not_ready" });
}

/** A service unheard from for this long is taken as gone for a form that moved to the portal. */
const UNHEARD_MS = 24 * 60 * 60_000;
const lost = (row: RequestRow): boolean => Date.now() - (row.checkedAt ?? row.documentCreatedAt ?? row.updatedAt).getTime() > UNHEARD_MS;

/**
 * The document in the signing service of a form staff now have signed in the portal: read as it stands, and withdrawn when nobody
 * has signed it. The request as it is afterwards, with no document once it is withdrawn; null when that couldn't be
 * told or done just now. With the service no longer connected, or unheard from for a day (the worker asks every few
 * minutes), a document the portal knows no signature of is left for the worker to withdraw
 * (form_withdrawal) should it answer again, so the form isn't stuck behind it.
 */
async function leaveService(ctx: ParentCtx, row: RequestRow, signing: Signing | null): Promise<RequestRow | null> {
  if (holdsSignature(row)) return row;
  const actor = parentActor({ id: ctx.parentId, email: ctx.email });
  if (signing && !(await mayAsk(ctx, row))) return null;
  const read = signing && await readAndStore(row, signing, { actor, ip: ctx.ip, ...PAGE });
  if (signing && read && (read.ok || !lost(row))) {
    if (!read.ok) return null;
    if (read.row.documentId === null || read.reading?.anySigned || read.row.state !== "waiting") return read.row;
    if (!(await claim(row.id))) return null;
    try {
      if (!(await withdraw(ctx, signing, read.row, "The club now has this form signed in the portal"))) return null;
    } finally {
      await release(row.id);
    }
  } else {
    await db.transaction(async (tx) => {
      const [left] = await tx.update(signatureRequest).set({ ...NO_DOCUMENT, preparingAt: null, updatedAt: new Date() })
        .where(and(eq(signatureRequest.id, row.id), eq(signatureRequest.documentId, row.documentId!), inArray(signatureRequest.state, ["not_opened", "waiting"]))).returning({ id: signatureRequest.id });
      if (!left) return;
      await leaveToWithdraw(tx, { signedIn: row.signedIn!, documentId: row.documentId!, anySigned: false, reason: "signed_in_portal" });
      await writeAudit({ actor, action: "form.document.withdraw", targetType: "signature_request", targetId: row.id, ip: ctx.ip,
        before: { documentId: row.documentId }, after: { reason: "The club now has this form signed in the portal", later: true } }, tx);
    });
  }
  const [fresh] = await db.select().from(signatureRequest).where(eq(signatureRequest.id, row.id));
  return fresh ?? null;
}

/**
 * Another open is making this document right now (the page drawn twice, or the other guardian at the same moment).
 * When it has finished, this open reads what it made; it never makes a second one.
 */
async function afterTheHold(ctx: ParentCtx, form: MyForm, row: RequestRow, mayWait: boolean): Promise<FormView> {
  const settled = mayWait ? await whenReleased(row.id) : null;
  return settled ? open(ctx, { ...form, row: settled }, false) : viewOf(ctx, row, { kind: "unavailable" });
}

export type FormActionResult = { ok: true; message: string } | { ok: false; errors: string[] };
/** One refusal for an id that isn't the family's own form, whatever the reason: it never says another family's form exists. */
export const NOT_YOUR_FORM: FormActionResult = { ok: false, errors: ["That form isn't here. Go back to Forms and open it again."] };
const CANT_ASK = "We couldn't check this form just now. Please try again in a few minutes.";

/**
 * Records that the signed-in guardian agrees to sign this form electronically: who, when, from which address, and
 * which version of the text. The form is found within the session's family; nothing is made in the signing service here.
 */
export async function agreeToSign(ctx: ParentCtx, requestId: unknown, userAgent: string | null): Promise<FormActionResult> {
  const form = await findMyForm(ctx, requestId);
  if (!form) return NOT_YOUR_FORM;
  if (form.row.state === "complete") return { ok: true, message: "This form is already signed." };
  if (form.row.signedIn !== "portal" && !canBeSigned(form.setting, await signingReady())) return { ok: false, errors: ["This form isn't ready to sign yet. Nothing is needed from you right now."] };
  await db.transaction(async (tx) => {
    const made = await recordConsent(tx, { requestId: form.row.id, parentId: ctx.parentId, name: ctx.name, email: ctx.email, ip: ctx.ip, userAgent });
    if (made) await writeAudit({ actor: parentActor({ id: ctx.parentId, email: ctx.email }), action: "form.consent.agree", targetType: "signature_request", targetId: form.row.id, ip: ctx.ip,
      after: { ...requestRecords(form.row), requirementId: form.row.requirementId } }, tx);
  });
  return { ok: true, message: "Thank you. The form is next." };
}

/**
 * Asks the signing service how the form stands and stores the answer: what the page calls when the signing frame says this
 * guardian has finished. The frame's message itself records nothing. The answer is the state in words.
 */
export async function checkMyForm(ctx: ParentCtx, requestId: unknown): Promise<FormActionResult & { state?: RequestRow["state"] }> {
  const form = await findMyForm(ctx, requestId);
  if (!form) return NOT_YOUR_FORM;
  const { row } = form;
  if (row.state === "complete" || row.state === "declined" || row.documentId === null) return { ok: true, message: wordsFor(row.state, row.signers, ctx.parentId), state: row.state };
  const signing = await signingReady();
  if (!signing || !(await hasConsent(row.id, ctx.parentId))) return { ok: false, errors: [CANT_ASK] };
  if (!(await mayAsk(ctx, row))) return { ok: false, errors: [CANT_ASK] };
  const read = await readAndStore(row, signing, { actor: parentActor({ id: ctx.parentId, email: ctx.email }), ip: ctx.ip, ...PAGE });
  if (!read.ok) return { ok: false, errors: [CANT_ASK] };
  return { ok: true, message: wordsFor(read.row.state, read.row.signers, ctx.parentId), state: read.row.state };
}

/**
 * Starts a declined form again: the declined document stays in the signing service as it is, and the request goes back to not
 * opened, so the next open makes a new document. Only a declined form can be started again.
 */
export async function startMyFormAgain(ctx: ParentCtx, requestId: unknown): Promise<FormActionResult> {
  const form = await findMyForm(ctx, requestId);
  if (!form) return NOT_YOUR_FORM;
  const { row } = form;
  if (row.state !== "declined") return { ok: false, errors: ["This form can't be started again: it wasn't declined."] };
  const done = await db.transaction(async (tx) => {
    const cleared = await tx.update(signatureRequest).set({ ...NO_DOCUMENT, updatedAt: new Date() })
      .where(and(eq(signatureRequest.id, row.id), eq(signatureRequest.familyId, form.familyId), eq(signatureRequest.state, "declined"))).returning({ id: signatureRequest.id });
    if (cleared.length === 0) return false;
    await writeAudit({ actor: parentActor({ id: ctx.parentId, email: ctx.email }), action: "form.document.restart", targetType: "signature_request", targetId: row.id, ip: ctx.ip,
      before: { state: "declined", documentId: row.documentId, declinedAt: row.declinedAt?.toISOString() ?? null }, after: { state: "not_opened" } }, tx);
    return true;
  });
  return done ? { ok: true, message: "Started again. You can sign it now." } : { ok: false, errors: ["This form can't be started again: it wasn't declined."] };
}
