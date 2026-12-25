// Staff only (it reads every family's completed forms): the worker's part in keeping signed forms (v1 spec §9.2 step 6
// and §9.4, as the Documenso verification changed them). A request that becomes complete is marked `evidence_owed`;
// a few of them each wake, oldest first, have their evidence fetched from the signing service that is on and kept in the
// portal's database: every part's sealed PDF, the certificate and the audit log as PDFs, the audit log as JSON, and the hash
// of each original PDF, as far as the service has them. Nothing is assumed about what the sealed PDF holds: the certificate
// and the audit log are kept as their own files whatever the service put inside it (verification, 1a point 4). Never imported by parent code
// (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts).
import "server-only";
import { createHash } from "node:crypto";
import { and, asc, count, eq, isNotNull, isNull, lte, min, or, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  formWithdrawal, signatureConsent, signatureRequest, signedFormEvidence, signedFormFile,
  type EvidenceOriginal,
} from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import { RECORDS_LOCK } from "@/lib/families/records-lock";
import { evidenceConsent, evidenceSigners, linksReadable, namesOf } from "@/lib/forms/evidence-names";
import { FORMS_WORKER, requestRecords } from "@/lib/forms/requests";
import { signingReady, type Signing } from "@/lib/forms/service";
import { WITHDRAWAL_WORDS } from "@/lib/forms/withdrawals";
import { signingProvider } from "@/plugins";
import type { SigningEvidence } from "@/plugins/types";
import { sendOwedCopies } from "./copies";
import { EVIDENCE_LATE_MS, nextEvidenceTry } from "./rules";

export const EVIDENCE_JOB = "forms.evidence";
/** One wake fetches the evidence of this many forms at most, the longest waiting first. */
export const EVIDENCE_PER_WAKE = 5;

/** The service couldn't be reached, or won't take the portal's key: nothing about one document, and the next would fare the same. */
const noAnswer = (code: string): boolean => code === "unreachable" || code === "timeout" || code === "unauthorized";

export const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

type Fetched = { kind: SigningEvidence["files"][number]["kind"]; position: number; itemId: string | null; bytes: Buffer; sha256: string };
type Evidence = { files: Fetched[]; originals: EvidenceOriginal[]; completedAt: Date | null };
type RequestRow = typeof signatureRequest.$inferSelect;

/** What the service gave as the proof of one complete document, each file with its hash; the originals are hashed and let go. */
function hashed(got: SigningEvidence): Evidence {
  const at = got.completedAt ? new Date(got.completedAt) : null;
  return {
    files: got.files.map((f) => ({ ...f, sha256: sha256(f.bytes) })),
    originals: got.originals.map((o) => ({ itemId: o.itemId, sha256: sha256(o.bytes), size: o.bytes.byteLength })),
    completedAt: at && !Number.isNaN(at.getTime()) ? at : null,
  };
}

const shown = (f: Pick<Fetched, "kind" | "position" | "sha256"> & { size: number }) => ({ kind: f.kind, position: f.position, sha256: f.sha256, size: f.size });

export type StoreOutcome = "stored" | "same" | "mismatch" | "gone";

/**
 * Why evidence fetched (or about to be) can't be kept yet, in the portal's own records rather than in the signing service:
 * `other_company`, QuickBooks is connected to a company other than the roster's, so the request's links can't be read
 * and the evidence couldn't keep whose form it was (a family or student with no link is no reason: its evidence is kept
 * with no copy); `moved_while_fetched`, the request moved to another family while its files were being fetched.
 * Recorded as the request's evidence error and said on the Health page's forms line. (Until migration 0036 the first
 * was `no_link`, for a record with no link too; a request still holding that code is tried again on its own schedule.)
 */
export type NotStoredCode = "other_company" | "moved_while_fetched";
export class EvidenceNotStored extends Error {
  constructor(readonly code: NotStoredCode) { super(code); }
}

/**
 * Keeps what was fetched, in one transaction with the audit row, and only then clears `evidence_owed`. A request that
 * already has its evidence (two wakes fetched it at once, or it was fetched again) keeps the first copy: the sealed
 * PDFs and the originals are compared by hash, and one that differs is audited as a mismatch and shown on the Health
 * page. The certificate and the audit log PDF may be made afresh by the service at each download, so theirs are not compared.
 */
export async function storeEvidence(row: RequestRow, got: Evidence, at: Date = new Date()): Promise<StoreOutcome> {
  const consents = await db.select().from(signatureConsent).where(eq(signatureConsent.requestId, row.id)).orderBy(asc(signatureConsent.agreedAt));
  return db.transaction(async (tx): Promise<StoreOutcome> => {
    // The roster lock, shared, before the request row: the order a move's follow-ups take (under the roster lock, then
    // the requests), so the two never deadlock; and no link is written while it is held (namesOf()).
    await tx.execute(sql`select pg_advisory_xact_lock_shared(${RECORDS_LOCK})`);
    // The company and the customers as they are now (namesOf() answers null while the links can't be read; runEvidenceJob()
    // checks that before fetching anything, and this is the last word). Null with no link: never filled in later.
    const names = await namesOf(tx, row);
    if (names === null) throw new EvidenceNotStored("other_company");
    const realmId = names.realmId;
    const [current] = await tx.select().from(signatureRequest).where(eq(signatureRequest.id, row.id)).for("update");
    if (!current || current.state !== "complete" || current.documentId === null || current.signedIn === null || current.documentId !== row.documentId || current.signedIn !== row.signedIn) return "gone";
    // Moved to another family while this was fetched: its names and customers are read again on the next try.
    if (String(current.familyId) !== String(row.familyId) || String(current.studentId) !== String(row.studentId)) throw new EvidenceNotStored("moved_while_fetched");
    const clear = () => tx.update(signatureRequest).set({ evidenceOwed: false, evidenceTries: 0, evidenceError: null, evidenceNextAt: null, updatedAt: at }).where(eq(signatureRequest.id, row.id));
    const [kept] = await tx.select().from(signedFormEvidence).where(eq(signedFormEvidence.requestId, row.id));
    if (kept) {
      const stored = await tx.select({ kind: signedFormFile.kind, position: signedFormFile.position, sha256: signedFormFile.sha256, size: signedFormFile.size }).from(signedFormFile).where(eq(signedFormFile.evidenceId, kept.id));
      const differs = [
        ...got.files.filter((f) => f.kind === "sealed_pdf").filter((f) => stored.find((s) => s.kind === "sealed_pdf" && s.position === f.position)?.sha256 !== f.sha256)
          .map((f) => ({ kind: f.kind, position: f.position, kept: stored.find((s) => s.kind === "sealed_pdf" && s.position === f.position)?.sha256 ?? null, fetched: f.sha256 })),
        ...got.originals.filter((o) => kept.originals.find((k) => k.itemId === o.itemId)?.sha256 !== o.sha256)
          .map((o) => ({ kind: "original_pdf", itemId: o.itemId, kept: kept.originals.find((k) => k.itemId === o.itemId)?.sha256 ?? null, fetched: o.sha256 })),
      ];
      await clear();
      if (differs.length === 0) return "same";
      await tx.update(signedFormEvidence).set({ mismatchAt: kept.mismatchAt ?? at }).where(eq(signedFormEvidence.id, kept.id));
      await writeAudit({ actor: FORMS_WORKER, action: "forms.evidence.mismatch", targetType: "signed_form_evidence", targetId: kept.id,
        after: { requestId: row.id, documentId: row.documentId, differs, keptFirst: true } }, tx);
      return "mismatch";
    }
    const signers = evidenceSigners(current);
    const consent = consents.map(evidenceConsent);
    const [evidence] = await tx.insert(signedFormEvidence).values({
      requestId: row.id, realmId, requirementId: row.requirementId, familyQboId: names.familyQboId, subjectQboId: names.subjectQboId, subjectKind: names.subjectKind,
      familyId: current.familyId, studentId: current.studentId,
      formTitle: names.formTitle, familyName: names.familyName, subjectName: current.subjectName, seasonName: names.seasonName,
      signedIn: current.signedIn, documentId: current.documentId, templateId: current.templateId, templateUpdatedAt: current.templateUpdatedAt, signers, consents: consent, originals: got.originals,
      completedAt: got.completedAt ?? current.completedAt, storedAt: at,
    }).returning({ id: signedFormEvidence.id });
    await tx.insert(signedFormFile).values(got.files.map((f) => ({ evidenceId: evidence!.id, kind: f.kind, position: f.position, itemId: f.itemId, bytes: f.bytes, size: f.bytes.byteLength, sha256: f.sha256 })));
    await clear();
    await writeAudit({ actor: FORMS_WORKER, action: "forms.evidence.stored", targetType: "signed_form_evidence", targetId: evidence!.id,
      after: { requestId: row.id, documentId: row.documentId, realmId, ...requestRecords(current),
        files: got.files.map((f) => shown({ ...f, size: f.bytes.byteLength })), originals: got.originals } }, tx);
    return "stored";
  });
}

/** A failed try: nothing is kept, `evidence_owed` stays, and the next try waits 5 minutes, then 30, then 3 hours. */
async function noteFailure(row: RequestRow, code: string, at: Date): Promise<void> {
  const tries = row.evidenceTries + 1;
  await db.update(signatureRequest).set({ evidenceTries: tries, evidenceError: code, evidenceNextAt: nextEvidenceTry(tries, at), updatedAt: at })
    .where(and(eq(signatureRequest.id, row.id), eq(signatureRequest.evidenceOwed, true)));
}

export type EvidenceRun = { fetched: number; stored: number; failed: number; mismatches: number; copies: { sent: number; failed: number; skipped: number }; withdrawn: number };

/**
 * One wake's share: nothing but the copies while no signing service is on and connected. The evidence of up to EVIDENCE_PER_WAKE forms, the longest
 * waiting first; then the guardians' copies owed for evidence already kept; then any document left to
 * withdraw. A service that can't be reached, or refuses its key, ends the fetching, and the withdrawing, for this wake.
 */
export async function runEvidenceJob(now: Date = new Date()): Promise<EvidenceRun> {
  const run: EvidenceRun = { fetched: 0, stored: 0, failed: 0, mismatches: 0, copies: { sent: 0, failed: 0, skipped: 0 }, withdrawn: 0 };
  const signing = await signingReady();
  if (signing) {
    const due = await db.select().from(signatureRequest)
      .where(and(eq(signatureRequest.evidenceOwed, true), eq(signatureRequest.state, "complete"), isNotNull(signatureRequest.documentId), eq(signatureRequest.signedIn, signing.key),
        or(isNull(signatureRequest.evidenceNextAt), lte(signatureRequest.evidenceNextAt, now))))
      .orderBy(sql`${signatureRequest.completedAt} asc nulls first`, asc(signatureRequest.id)).limit(EVIDENCE_PER_WAKE);
    for (const row of due) {
      run.fetched++;
      // Nothing is asked of the service for evidence that couldn't be kept: QuickBooks is connected to a company other
      // than the roster's, so the request's links can't be read. That is QuickBooks' connection to mend, not
      // the service's, and its code says so. A record with no link is no reason to wait: its evidence keeps no copy.
      if (!(await linksReadable()).readable) {
        run.failed++;
        await noteFailure(row, "other_company", now);
        continue;
      }
      const got = await signing.service.evidence(row.documentId!, row.id);
      if (!got.ok) {
        run.failed++;
        await noteFailure(row, got.code, now);
        if (noAnswer(got.code)) break;
        continue;
      }
      try {
        const outcome = await storeEvidence(row, hashed(got.value), now);
        if (outcome === "stored") run.stored++;
        if (outcome === "mismatch") run.mismatches++;
      } catch (e) {
        run.failed++;
        await noteFailure(row, e instanceof EvidenceNotStored ? e.code : "unexpected", now);
      }
    }
    run.withdrawn = await withdrawLeftDocuments(signing);
  }
  run.copies = await sendOwedCopies();
  return run;
}

/**
 * Withdraws the documents left to the worker (leaveToWithdraw()), each with why. Each is read first, since it was
 * queued from what the portal last stored: one the service has sealed since is never deleted or cancelled (it is
 * left there and audited for staff, form.document.withdraw.kept); one that can't be signed any more needs
 * nothing; otherwise it is deleted while nobody has signed it and cancelled once anyone has. A service that gives no
 * answer, or has too many requests, ends the pass and counts no try, so an outage is waited out however long it is. A document it answers about and
 * refuses eleven times is audited as failed, with its code, and dropped: never recorded as done.
 */
async function withdrawLeftDocuments(signing: Signing): Promise<number> {
  const rows = await db.select().from(formWithdrawal).where(eq(formWithdrawal.signedIn, signing.key)).orderBy(asc(formWithdrawal.createdAt)).limit(EVIDENCE_PER_WAKE);
  let done = 0;
  for (const w of rows) {
    const one = and(eq(formWithdrawal.signedIn, w.signedIn), eq(formWithdrawal.documentId, w.documentId));
    let how: "cancel" | "delete" | "already_gone" | "kept_complete" = "already_gone";
    let failure: string | null = null;
    const read = await signing.service.read(w.documentId, { requestId: null });
    if (!read.ok) failure = read.code;
    else {
      const { state, anySigned } = read.value;
      how = state === "complete" ? "kept_complete" : state === "gone" || state === "declined" ? "already_gone" : w.anySigned || anySigned ? "cancel" : "delete";
      if (how === "cancel" || how === "delete") {
        const withdrawn = await signing.service.withdraw(w.documentId, how, { reason: WITHDRAWAL_WORDS[w.reason] });
        if (!withdrawn.ok && withdrawn.code === "not_found") how = "already_gone";
        else if (!withdrawn.ok) failure = withdrawn.code;
      }
    }
    if (failure !== null && (noAnswer(failure) || failure === "rate_limited")) break; // too many requests says nothing of this document
    if (failure !== null && w.tries < 10) { await db.update(formWithdrawal).set({ tries: w.tries + 1 }).where(one); continue; }
    await db.transaction(async (tx) => {
      await tx.delete(formWithdrawal).where(one);
      const action = failure !== null ? "form.document.withdraw.failed" : how === "kept_complete" ? "form.document.withdraw.kept" : "form.document.withdraw";
      await writeAudit({ actor: FORMS_WORKER, action, targetType: "envelope", targetId: w.documentId,
        after: { signedIn: w.signedIn, reason: w.reason, ...(failure !== null ? { error: failure, tries: w.tries + 1 } : { how }) } }, tx);
    });
    if (failure === null) done++;
  }
  return done;
}

/**
 * For the Health page: complete forms whose evidence isn't kept yet, how many waited more than an hour, how many of
 * those last waited because QuickBooks is connected to a company other than the roster's (`otherCompany`), and any
 * hash mismatch. Only the service that is on can be waited for: one turned off with copies still there brings none.
 */
export async function evidenceHealth(now: Date = new Date()): Promise<{ waiting: number; late: number; oldestCompletedAt: Date | null; mismatches: number; otherCompany: number }> {
  const on = (await signingProvider())?.key ?? null;
  const awaited = and(eq(signatureRequest.evidenceOwed, true), eq(signatureRequest.state, "complete"), on === null ? sql`false` : eq(signatureRequest.signedIn, on));
  const [owed] = await db.select({ n: count(), oldest: min(signatureRequest.completedAt) }).from(signatureRequest).where(awaited);
  const [late] = await db.select({ n: count() }).from(signatureRequest)
    .where(and(awaited, lte(signatureRequest.completedAt, new Date(now.getTime() - EVIDENCE_LATE_MS))));
  const [mismatched] = await db.select({ n: count() }).from(signedFormEvidence).where(isNotNull(signedFormEvidence.mismatchAt));
  const [elsewhere] = await db.select({ n: count() }).from(signatureRequest)
    .where(and(awaited, eq(signatureRequest.evidenceError, "other_company")));
  return { waiting: owed?.n ?? 0, late: late?.n ?? 0, oldestCompletedAt: owed?.oldest ?? null, mismatches: mismatched?.n ?? 0, otherCompany: elsewhere?.n ?? 0 };
}
