import { createHash } from "node:crypto";
import type postgres from "postgres";

/**
 * A form signed in the portal itself (docs/superpowers/specs/2026-12-21-signing-design.md), as src/lib/forms/ stores one:
 * its words as version 1, each signature, the complete request and its record. scripts/seed-e2e.ts stores one signed for
 * the Quetzalcoatl family and one for Zelda's second family, whose typed name is in OTHER_FAMILIES
 * (tests/e2e/parent-session.spec.ts).
 */
export const E2E_PORTAL_FORM = {
  title: "Band hall rules", words: "We will leave the band hall as we found it.",
  own: "e2e00000-0000-4000-8000-000000000011", other: "e2e00000-0000-4000-8000-000000000012", otherTyped: "Wilhelmina Hallsigner",
};
const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
export const wordsJson = (...paragraphs: string[]) => JSON.stringify({ type: "doc", content: paragraphs.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })) });

/** The words of a form requirement, as version 1; its id. */
export async function storeWords(sql: postgres.Sql | postgres.TransactionSql, requirementId: string, body: string): Promise<string> {
  const [v] = await sql`INSERT INTO form_version (requirement_id, n, body, sha256) VALUES (${requirementId}, 1, ${body}, ${sha(body)}) RETURNING id`;
  return v!.id as string;
}

/** One family's form, signed and kept. */
export async function storePortalSigned(tx: postgres.TransactionSql, o: { id: string; requirementId: string; versionId: string; body: string; title: string; familyId: string; familyName: string;
  guardian: { parentId: string; name: string; email: string }; typedName: string }): Promise<void> {
  const at = "2026-11-10T15:00:00.000Z", g = o.guardian;
  const signers = [{ parentId: g.parentId, recipientId: null, name: g.name, email: g.email, signedAt: at }];
  await tx`INSERT INTO signature_request (id, requirement_id, family_id, state, signed_in, signers_mode, subject_name, signers, all_signed_at, completed_at, evidence_owed)
           VALUES (${o.id}, ${o.requirementId}, ${o.familyId}, 'complete', 'portal', 'any', ${o.familyName}, ${tx.json(signers)}, ${at}, ${at}, false)`;
  await tx`INSERT INTO form_signature (request_id, parent_id, version_id, form_title, typed_name, name, email, signed_at) VALUES (${o.id}, ${g.parentId}, ${o.versionId}, ${o.title}, ${o.typedName}, ${g.name}, ${g.email}, ${at})`;
  const consent = { parentId: g.parentId, name: g.name, email: g.email, textVersion: "2026-11-16", agreedAt: at };
  const record = Buffer.from(JSON.stringify({ format: "boosters-rocket-signed-form-1", requestId: o.id, form: o.title, season: "Fall 2026", club: "Lakeside Band Boosters", family: o.familyName,
    signedFor: { kind: "family", name: o.familyName }, words: { version: 1, sha256: sha(o.body), text: o.body },
    signatures: [{ parentId: g.parentId, formTitle: o.title, nameOnFile: g.name, nameTyped: o.typedName, email: g.email, signedAt: at, ip: null, browser: null }], consents: [{ ...consent, ip: null, browser: null }], completedAt: at }, null, 2));
  const [e] = await tx`INSERT INTO signed_form_evidence (request_id, requirement_id, subject_kind, family_id, form_title, family_name, subject_name, season_name, signed_in, signers, consents, originals, completed_at, copies_done_at)
           VALUES (${o.id}, ${o.requirementId}, 'family', ${o.familyId}, ${o.title}, ${o.familyName}, ${o.familyName}, 'Fall 2026', 'portal',
             ${tx.json([{ parentId: g.parentId, name: g.name, email: g.email, signedAt: at }])}, ${tx.json([{ ...consent, ip: null, userAgent: null }])}, ${tx.json([])}, ${at}, now()) RETURNING id`;
  await tx`INSERT INTO signed_form_file (evidence_id, kind, position, bytes, size, sha256) VALUES (${e!.id}, 'portal_record', 1, ${record}, ${record.length}, ${sha(record)})`;
}

/** Everything stored about these requirements' forms, taken away: for a spec's own form, never the seed's. */
export async function removePortalForm(sql: postgres.Sql, requirementId: string): Promise<void> {
  await sql.begin(async (tx) => {
    const requests = tx`SELECT id FROM signature_request WHERE requirement_id = ${requirementId}`;
    const kept = tx`SELECT id FROM signed_form_evidence WHERE requirement_id = ${requirementId}`;
    await tx`DELETE FROM signed_form_copy WHERE evidence_id IN (${kept})`;
    await tx`DELETE FROM signed_form_file WHERE evidence_id IN (${kept})`;
    await tx`DELETE FROM signed_form_evidence WHERE requirement_id = ${requirementId}`;
    await tx`DELETE FROM form_signature WHERE request_id IN (${requests})`;
    await tx`DELETE FROM signature_consent WHERE request_id IN (${requests})`;
    await tx`DELETE FROM signature_request WHERE requirement_id = ${requirementId}`;
    await tx`DELETE FROM form_version WHERE requirement_id = ${requirementId}`;
    await tx`DELETE FROM requirement_cover WHERE requirement_id = ${requirementId}`;
    await tx`DELETE FROM requirement WHERE id = ${requirementId}`;
  });
}
