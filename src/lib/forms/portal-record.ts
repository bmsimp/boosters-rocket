// The record of a form signed in the portal (docs/superpowers/specs/2026-12-21-signing-design.md, section 3): one JSON
// file, written in the transaction that takes the last signature, into the tables every signed form's evidence is kept
// in. It holds all there is to know about the signing: the names as they were, the words in full, who signed and how,
// and their consent. Its own SHA-256 is kept beside it and goes to each guardian by email. It isn't a sealed PDF, and
// no screen says it is. Imports no staff-only module (tests/integration/page-guards.test.ts scans this folder).
import "server-only";
import { createHash } from "node:crypto";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { formSignature, signatureConsent, signedFormEvidence, signedFormFile } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import type { MessageBody } from "@/lib/messages/body";
import { NO_COPIES, copiesOf, evidenceConsent, evidenceSigners, recordNamesOf } from "./evidence-names";
import { requestRecords, type RequestRow } from "./requests";
import { wordsOf, type FormVersion } from "./words";

/** The file's shape. A change to it is a new `format`, since every file kept stays as it is. */
export type PortalRecord = {
  format: "boosters-rocket-signed-form-1";
  requestId: string;
  form: string; season: string | null; club: string; family: string | null;
  signedFor: { kind: "family" | "student"; name: string | null };
  /** `text` is the version's stored text, exactly: its SHA-256 is `sha256`. */
  words: { version: number; sha256: string; text: string };
  /** `formTitle` is the form's title as each of them signed it; `form` above is its title when the last one did. */
  signatures: { parentId: string; formTitle: string; nameOnFile: string; nameTyped: string; email: string; signedAt: string; ip: string | null; browser: string | null }[];
  consents: { parentId: string; name: string; email: string; textVersion: string; agreedAt: string; ip: string | null; browser: string | null }[];
  completedAt: string;
};

/**
 * Keeps the record of a request that is complete, in the caller's transaction, which holds the records lock shared and
 * the request's row. The QuickBooks copies are the evidence's as for any other form, but a guardian's signature never
 * waits for them: while QuickBooks is connected to another company they are left out, as for a family with no link.
 */
export async function storePortalRecord(tx: Tx, row: RequestRow, version: FormVersion, club: string, o: { actor: Actor; ip: string | null }, at: Date): Promise<string> {
  const signatures = await tx.select().from(formSignature).where(and(eq(formSignature.requestId, row.id), isNull(formSignature.endedAt))).orderBy(asc(formSignature.signedAt), asc(formSignature.id));
  const consents = await tx.select().from(signatureConsent).where(and(eq(signatureConsent.requestId, row.id), inArray(signatureConsent.parentId, signatures.map((s) => s.parentId))))
    .orderBy(asc(signatureConsent.agreedAt));
  const names = await recordNamesOf(tx, row);
  const copies = (await copiesOf(tx, row)) ?? NO_COPIES;
  const record: PortalRecord = {
    format: "boosters-rocket-signed-form-1", requestId: row.id,
    form: names.formTitle, season: names.seasonName, club, family: names.familyName, signedFor: { kind: names.subjectKind, name: row.subjectName },
    words: { version: version.n, sha256: version.sha256, text: version.body },
    signatures: signatures.map((s) => ({ parentId: s.parentId, formTitle: s.formTitle, nameOnFile: s.name, nameTyped: s.typedName, email: s.email, signedAt: s.signedAt.toISOString(), ip: s.ip, browser: s.userAgent })),
    consents: consents.map((c) => ({ parentId: c.parentId, name: c.parentName, email: c.parentEmail, textVersion: c.textVersion, agreedAt: c.agreedAt.toISOString(), ip: c.ip, browser: c.userAgent })),
    completedAt: at.toISOString(),
  };
  const bytes = Buffer.from(JSON.stringify(record, null, 2), "utf8");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const [evidence] = await tx.insert(signedFormEvidence).values({
    requestId: row.id, ...copies, requirementId: row.requirementId, subjectKind: names.subjectKind, familyId: row.familyId, studentId: row.studentId,
    formTitle: names.formTitle, familyName: names.familyName, subjectName: row.subjectName, seasonName: names.seasonName, signedIn: "portal", documentId: null,
    signers: evidenceSigners(row), consents: consents.map(evidenceConsent), originals: [], completedAt: at, storedAt: at,
  }).returning({ id: signedFormEvidence.id });
  await tx.insert(signedFormFile).values({ evidenceId: evidence!.id, kind: "portal_record", position: 1, itemId: null, bytes, size: bytes.byteLength, sha256 });
  await writeAudit({ actor: o.actor, action: "forms.evidence.stored", targetType: "signed_form_evidence", targetId: evidence!.id, ip: o.ip,
    after: { requestId: row.id, signedIn: "portal", realmId: copies.realmId, ...requestRecords(row), files: [{ kind: "portal_record", position: 1, sha256, size: bytes.byteLength }] } }, tx);
  return evidence!.id;
}

/** What a page or a mail shows of a record: the words as they are drawn, checked again on the way out, and who signed. */
export type SignedRecord = {
  form: string; season: string | null; club: string; signedFor: string | null; family: string | null; version: number;
  body: MessageBody;
  signatures: { parentId: string; nameOnFile: string; nameTyped: string; email: string; signedAt: string }[];
};

/** One evidence row's portal record and its code (the file's SHA-256 as kept); null when it has none. The caller has found the row by its own rules. */
export async function readPortalRecord(evidenceId: string): Promise<{ record: SignedRecord; sha256: string } | null> {
  const [file] = await db.select({ bytes: signedFormFile.bytes, sha256: signedFormFile.sha256 }).from(signedFormFile)
    .where(and(eq(signedFormFile.evidenceId, evidenceId), eq(signedFormFile.kind, "portal_record")));
  if (!file) return null;
  const r = JSON.parse(file.bytes.toString("utf8")) as PortalRecord;
  return { sha256: file.sha256, record: {
    form: r.form, season: r.season, club: r.club, signedFor: r.signedFor.name, family: r.family, version: r.words.version, body: wordsOf(r.words.text),
    signatures: r.signatures.map((s) => ({ parentId: s.parentId, nameOnFile: s.nameOnFile, nameTyped: s.nameTyped, email: s.email, signedAt: s.signedAt })),
  } };
}
