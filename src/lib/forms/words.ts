// The words of a form signed in the portal (docs/superpowers/specs/2026-12-21-signing-design.md, section 2): each saved
// state is a version that never changes, and the newest is the one signed next, except on a form a guardian has signed
// already, where the others sign the version the first one signed. Imports no staff-only module
// (tests/integration/page-guards.test.ts scans this folder).
import "server-only";
import { createHash } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { formSignature, formVersion, requirement } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { EMPTY_BODY, storedBody, type MessageBody } from "@/lib/messages/body";
import { settingFacts } from "./how";
import { checkWords } from "./words-check";
import type { AttachOp } from "./attach";

export type FormVersion = typeof formVersion.$inferSelect;
export const sha256Of = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

/** A version's words as they are drawn, checked again on the way out (storedBody()); a form's words hold no picture. */
export function wordsOf(text: string): MessageBody {
  try { return storedBody(JSON.parse(text), []); } catch { return EMPTY_BODY; }
}

/** Whether a version's words can be drawn as they were saved: words no one could read are never signed. */
export function readable(text: string): boolean {
  try { return checkWords(JSON.parse(text)).ok; } catch { return false; }
}

/** The newest words of a form: what its next first signature is made on. Null until staff have saved any. */
export async function newestVersion(requirementId: string, tx?: Tx): Promise<FormVersion | null> {
  const [v] = await (tx ?? db).select().from(formVersion).where(eq(formVersion.requirementId, requirementId)).orderBy(desc(formVersion.n)).limit(1);
  return v ?? null;
}

/** The words to sign on a request now: the version a guardian has signed already, or the form's newest. */
export async function versionToSign(request: { id: string; requirementId: string }, tx?: Tx): Promise<FormVersion | null> {
  const [signed] = await (tx ?? db).select({ version: formVersion }).from(formSignature).innerJoin(formVersion, eq(formVersion.id, formSignature.versionId))
    .where(and(eq(formSignature.requestId, request.id), isNull(formSignature.endedAt))).orderBy(asc(formSignature.signedAt)).limit(1);
  return signed?.version ?? newestVersion(request.requirementId, tx);
}

/** Ends a request's signatures as it starts again: they are kept, stamped, and count for nothing any more. */
export async function endSignatures(tx: Tx, requestId: string, at: Date): Promise<void> {
  await tx.update(formSignature).set({ endedAt: at }).where(and(eq(formSignature.requestId, requestId), isNull(formSignature.endedAt)));
}

/** Copies the newest words of each form to the requirement made from it, as its version 1 (a season copied from the last). */
export async function copyWords(tx: Tx, pairs: readonly { from: string; to: string }[], actor: Actor): Promise<void> {
  if (pairs.length === 0) return;
  const versions = await tx.select().from(formVersion).where(inArray(formVersion.requirementId, pairs.map((p) => p.from))).orderBy(desc(formVersion.n));
  const made = pairs.flatMap(({ from, to }) => {
    const v = versions.find((x) => x.requirementId === from);
    return v ? [{ requirementId: to, n: 1, body: v.body, sha256: v.sha256, savedBy: actor.id }] : [];
  });
  if (made.length) await tx.insert(formVersion).values(made);
}

const GONE = "That isn't there any more. Reload the page.";
export const SAVED_SINCE = "Someone saved this form after you opened it, so yours wasn't saved. Copy what you changed, reload the page and make your change to the new words.";

/**
 * Saves the words of a form signed in the portal and who must sign it, as a new version (one whose words are the same
 * as the newest is not saved again, so a guardian reading them isn't asked to start over because who must sign
 * changed). Families can sign it at once. A form anyone has signed keeps the words they signed. `basedOn` is the
 * version the editor was opened on (null for none): words saved by someone else since are never written over.
 */
export async function saveFormWords(requirementId: string, input: { body: unknown; signers: "any" | "every"; basedOn: string | null }, o: AttachOp): Promise<{ ok: true } | { ok: false; errors: string[] }> {
  const checked = checkWords(input.body);
  if (!checked.ok) return { ok: false, errors: [checked.error] };
  const text = JSON.stringify(checked.body), hash = sha256Of(text);
  return db.transaction(async (tx) => {
    const [r] = await tx.select().from(requirement).where(eq(requirement.id, requirementId)).for("update");
    if (!r) return { ok: false as const, errors: [GONE] };
    if (r.kind !== "form") return { ok: false as const, errors: ["Only a form requirement has words to sign."] };
    const newest = await newestVersion(r.id, tx);
    if ((newest?.id ?? null) !== input.basedOn) return { ok: false as const, errors: [SAVED_SINCE] };
    const version = newest?.sha256 === hash ? newest
      : (await tx.insert(formVersion).values({ requirementId: r.id, n: (newest?.n ?? 0) + 1, body: text, sha256: hash, savedBy: o.actor.id }).returning())[0]!;
    const form = { signedIn: "portal" as const, signers: input.signers };
    await tx.update(requirement).set({ form, updatedAt: new Date() }).where(eq(requirement.id, r.id));
    await writeAudit({ actor: o.actor, action: "forms.words.save", permission: o.permission, targetType: "requirement", targetId: r.id, ip: o.ip,
      before: { title: r.title, form: settingFacts(r.form ?? null), version: newest?.n ?? null },
      after: { title: r.title, form: settingFacts(form), version: version.n, versionId: version.id, sha256: version.sha256 } }, tx);
    return { ok: true as const };
  });
}
