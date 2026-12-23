// The names and copies a signed form's evidence keeps, for the one request it is of: read by the worker's store of a
// form signed in a signing service (src/lib/signed-forms/evidence-job.ts) and by a guardian's own signature in the portal
// (./portal-record.ts). It reads that request's records alone, and imports no staff-only module
// (tests/integration/page-guards.test.ts scans this folder).
import "server-only";
import { eq } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { family, requirement, season, seasonStep, type EvidenceConsent, type EvidenceSigner, type signatureConsent } from "@/lib/db/schema";
import { recordLinks } from "@/plugins";
import type { RequestRow } from "./requests";

/**
 * Whether the request's links can be read now. While QuickBooks is connected to a company other than the roster's,
 * every lookup through a link answers nothing though the links exist (recordsCompany() is null while the roster names a
 * company), so a record with no link can't be told from one whose link can't be read. Otherwise the links are read in
 * the roster's company, or there is no company at all (the roster names none: a club with no accounting system), and a
 * record with no link is no reason to wait.
 */
export async function linksReadable(tx?: Tx): Promise<{ readable: false } | { readable: true; realmId: string | null }> {
  const [source, company] = await Promise.all([recordLinks().rosterSource(tx), recordLinks().recordsCompany(tx)]);
  if (source !== null && company !== source) return { readable: false };
  return { readable: true, realmId: source };
}

export type RecordNames = { formTitle: string; seasonName: string | null; familyName: string | null; subjectKind: "family" | "student" };
export type Copies = { realmId: string | null; familyQboId: string | null; subjectQboId: string | null };
export type Names = RecordNames & Copies;
export const NO_COPIES: Copies = { realmId: null, familyQboId: null, subjectQboId: null };

/** The names as they are now: the form's title, its season, the family (the app's record of it). */
export async function recordNamesOf(tx: Tx, row: RequestRow): Promise<RecordNames> {
  const [r] = await tx.select({ title: requirement.title, seasonName: season.name }).from(requirement)
    .innerJoin(seasonStep, eq(seasonStep.id, requirement.stepId)).innerJoin(season, eq(season.id, seasonStep.seasonId)).where(eq(requirement.id, row.requirementId));
  const [mine] = await tx.select({ name: family.name }).from(family).where(eq(family.id, row.familyId));
  return { formTitle: r?.title ?? "Form", seasonName: r?.seasonName ?? null, familyName: mine?.name ?? null, subjectKind: row.studentId === null ? "family" : "student" };
}

/**
 * The QuickBooks customers of the request's family and student records, in the roster's company, which the evidence
 * keeps as its own copies of whose form it was (family_qbo_id, subject_qbo_id), each null when that record has no link;
 * with them the company (realm_id), kept only with the family's copy. A QuickBooks id is never kept without its
 * company, so a family with no link keeps no copy at all, whatever its student's link. Read in the store's own
 * transaction, which holds the records lock shared: every write of a link holds it exclusively (a staff roster write's
 * changeOwnRecord() under lockRosterAs(), "Create a family from this" and "Create in QuickBooks and link", the change
 * of company's clear), so a link made at that moment is either in these copies or made after the evidence is kept,
 * never missed or half-seen. Null when the links can't be read.
 */
export async function copiesOf(tx: Tx, row: RequestRow): Promise<Copies | null> {
  const links = await linksReadable(tx);
  if (!links.readable) return null;
  const familyQboId = links.realmId === null ? null : await recordLinks().customerOfFamily(row.familyId, tx);
  if (familyQboId === null) return NO_COPIES;
  return { realmId: links.realmId, familyQboId, subjectQboId: row.studentId === null ? familyQboId : await recordLinks().customerOfStudent(row.studentId, tx) };
}

/** Both, for a store that can wait for the links; null while they can't be read. */
export async function namesOf(tx: Tx, row: RequestRow): Promise<Names | null> {
  const copies = await copiesOf(tx, row);
  return copies === null ? null : { ...(await recordNamesOf(tx, row)), ...copies };
}

/** The request's signers and a consent, as the evidence copies them. */
export const evidenceSigners = (row: Pick<RequestRow, "signers">): EvidenceSigner[] =>
  row.signers.map((s) => ({ parentId: s.parentId || null, name: s.name, email: s.email, signedAt: s.signedAt }));
export const evidenceConsent = (c: typeof signatureConsent.$inferSelect): EvidenceConsent =>
  ({ parentId: c.parentId, name: c.parentName, email: c.parentEmail, textVersion: c.textVersion, agreedAt: c.agreedAt.toISOString(), ip: c.ip, userAgent: c.userAgent });
