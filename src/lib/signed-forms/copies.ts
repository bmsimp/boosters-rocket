// Staff only (it reads the kept forms of every family): the copy of a signed form each guardian who signed it is
// emailed, once, after its evidence is kept (v1 spec §9.2 step 6). Never imported by parent code (STAFF_ONLY_IMPORTS
// in tests/integration/page-guards.test.ts).
import "server-only";
import { and, asc, eq, isNull, ne } from "drizzle-orm";
import { env } from "@/env";
import { db } from "@/lib/db/client";
import { family, guardian, parent, signedFormCopy, signedFormEvidence, signedFormFile } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import { readPortalRecord } from "@/lib/forms/portal-record";
import { FORMS_WORKER, signedWithin } from "@/lib/forms/requests";
import { bodyMail } from "@/lib/messages/body";
import { signedFormCopyMessage, signedFormWordsMessage } from "@/lib/mail/messages";
import { currentBrand, sendMail } from "@/lib/mail/send";
import { getStoredMailConfig } from "@/lib/mail/settings";
import { getClubSettings } from "@/lib/settings/club";
import { ATTACH_LIMIT_BYTES } from "./rules";

/** The kept forms whose copies one wake deals with, at most. */
export const COPIES_PER_WAKE = 10;

/** Where a guardian downloads their family's signed form, signed in: the parent download (src/app/(parent)/forms/[id]/signed). */
export const parentDownloadLink = (requestId: string): string => `${env.APP_URL.replace(/\/+$/, "")}/forms/${requestId}/signed`;
/** The form's own page, which offers each part of a signed form of several parts for download. */
export const parentFormLink = (requestId: string): string => `${env.APP_URL.replace(/\/+$/, "")}/forms/${requestId}`;

/** The page with a form signed in the portal: its words and who signed (src/app/(parent)/forms/[id]/record). */
export const parentRecordLink = (requestId: string): string => `${parentFormLink(requestId)}/record`;
/** An instant as the mail says it, in the club's own time: "January 14, 2027 at 7:42 PM". */
export const signedWhen = (iso: string, timeZone: string): string => {
  const at = new Date(iso);
  return `${new Intl.DateTimeFormat("en-US", { timeZone, month: "long", day: "numeric", year: "numeric" }).format(at)} at ${new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(at).replace(/\s/g, " ")}`;
};

export type CopyCounts = { sent: number; failed: number; skipped: number };

/** Who signed, for the mail: the name typed is said only when it isn't the name on file. */
async function signerWords(signatures: { nameOnFile: string; nameTyped: string; signedAt: string }[]) {
  const { timeZone } = await getClubSettings();
  return signatures.map((s) => ({ name: s.nameOnFile, when: signedWhen(s.signedAt, timeZone), typed: s.nameTyped === s.nameOnFile ? null : s.nameTyped }));
}

/**
 * The copies owed for evidence already kept: to each guardian recorded as a signer on the request, and to nobody
 * else. A guardian who is blocked, or whose link to the family is closed by then, gets nothing (one whose student
 * moved to another family before the evidence was kept is reached through their link to the family they signed in). Each send is claimed
 * first, in one statement (signed_form_copy), so two wakes can never send one twice, and it is never tried again
 * after a failure. Nothing goes while outgoing mail isn't set up: the copies wait for it. Evidence of an earlier
 * QuickBooks company sends nothing. The copy of a form signed in the portal is its words and who signed, written in the
 * email itself, with the SHA-256 of the record kept; one of a student who moved goes without the link, whose page is
 * the new family's.
 */
export async function sendOwedCopies(): Promise<CopyCounts> {
  const counts: CopyCounts = { sent: 0, failed: 0, skipped: 0 };
  if (!(await getStoredMailConfig())) return counts;
  const owed = await db.select().from(signedFormEvidence).where(and(isNull(signedFormEvidence.copiesDoneAt), isNull(signedFormEvidence.earlierCompanyAt)))
    .orderBy(asc(signedFormEvidence.storedAt)).limit(COPIES_PER_WAKE);
  for (const evidence of owed) {
    if (evidence.requestId === null) continue;
    const sealed = await db.select({ size: signedFormFile.size }).from(signedFormFile).where(and(eq(signedFormFile.evidenceId, evidence.id), eq(signedFormFile.kind, "sealed_pdf")));
    // One item small enough to attach goes with the email; a larger one, or several, is a link to the signed-in download.
    const attach = sealed.length === 1 && sealed[0]!.size < ATTACH_LIMIT_BYTES;
    const pdf = attach ? (await db.select({ bytes: signedFormFile.bytes }).from(signedFormFile)
      .where(and(eq(signedFormFile.evidenceId, evidence.id), eq(signedFormFile.kind, "sealed_pdf"))))[0]!.bytes : null;
    const kept = evidence.signedIn === "portal" ? await readPortalRecord(evidence.id) : null;
    const signers = [...new Set(evidence.signers.filter((s) => s.parentId && s.signedAt).map((s) => s.parentId!))];
    for (const parentId of signers) {
      // The claim, in one statement: only the call that makes the row sends.
      const claimed = await db.insert(signedFormCopy).values({ evidenceId: evidence.id, parentId }).onConflictDoNothing().returning({ id: signedFormCopy.id });
      if (claimed.length === 0) continue;
      const done = (outcome: "sent" | "failed" | "skipped", how: "attached" | "link" | "words" | null) =>
        db.update(signedFormCopy).set({ outcome, how, doneAt: new Date() }).where(eq(signedFormCopy.id, claimed[0]!.id));
      const audit = { targetType: "signed_form_evidence", targetId: evidence.id };
      // Their open link to the family the form is kept under, or, when its student moved to another family before the
      // evidence was kept (formsForMovedStudent), to the family they signed it in: the one every signer is a guardian
      // of. The download link is the new family's, so a moved form whose PDF can't go with the email is skipped.
      // Memberships are of the app's own families (guardian.family_id), and the evidence names the family it is kept under now.
      const links = (await db.select({ email: parent.email, familyId: guardian.familyId }).from(guardian).innerJoin(parent, eq(parent.id, guardian.parentId))
        .where(and(eq(guardian.parentId, parentId), ne(guardian.status, "disabled"), eq(parent.blocked, false))))
        .flatMap((l) => (l.familyId === null ? [] : [{ email: l.email, familyId: l.familyId }]));
      let to = evidence.familyId === null ? undefined : links.find((l) => String(l.familyId) === String(evidence.familyId));
      if (!to && (pdf || kept)) for (const l of links) if (await signedWithin(l.familyId, evidence.signers.map((x) => ({ parentId: x.parentId ?? "" })))) { to = l; break; }
      if (!to) {
        await done("skipped", null);
        await writeAudit({ actor: FORMS_WORKER, action: "forms.copy.skipped", ...audit, after: { parentId, requestId: evidence.requestId, reason: "no_open_link" } });
        counts.skipped++;
        continue;
      }
      const forName = evidence.subjectName ?? evidence.familyName ?? "your family";
      // The Family name field: the family this copy is sent through, the guardian's own. The evidence keeps its name as
      // it was when the form was kept (a rename since is not read: it is still that family's own name); a form whose
      // student moved goes through the family it was signed in, whose name is read by its id.
      const familyName = String(to.familyId) === String(evidence.familyId) ? evidence.familyName
        : (await db.select({ name: family.name }).from(family).where(eq(family.id, to.familyId)))[0]?.name ?? null;
      const message = kept ? signedFormWordsMessage(await currentBrand(), to.email, { familyName, formTitle: evidence.formTitle, forName, words: bodyMail(kept.record.body), code: kept.sha256,
        signers: await signerWords(kept.record.signatures),
        link: String(to.familyId) === String(evidence.familyId) ? parentRecordLink(evidence.requestId) : null })
        : signedFormCopyMessage(await currentBrand(), to.email, { familyName, formTitle: evidence.formTitle, forName, pdf, parts: sealed.length,
        link: sealed.length > 1 ? parentFormLink(evidence.requestId) : parentDownloadLink(evidence.requestId) });
      const sent = await sendMail(message, { purpose: "form_copy", actor: FORMS_WORKER });
      const how = kept ? "words" : pdf ? "attached" : "link";
      await done(sent.ok ? "sent" : "failed", how);
      await writeAudit({ actor: FORMS_WORKER, action: sent.ok ? "forms.copy.sent" : "forms.copy.failed", ...audit,
        after: { parentId, requestId: evidence.requestId, how, ...(sent.ok ? {} : { error: sent.error }) } });
      if (sent.ok) counts.sent++; else counts.failed++;
    }
    await db.update(signedFormEvidence).set({ copiesDoneAt: new Date() }).where(eq(signedFormEvidence.id, evidence.id));
  }
  return counts;
}
