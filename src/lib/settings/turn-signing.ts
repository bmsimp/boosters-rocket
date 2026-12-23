import "server-only";
import { and, eq, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { formWithdrawal, setting, signatureRequest } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { CLAIM_MS, NO_DOCUMENT } from "@/lib/forms/requests";
import { pluginsOn, signingPlugins, signingProvider } from "@/plugins";
import { PLUGINS_ON_KEY, type TurnOffBlocker } from "@/plugins/types";
import { TURN_ON_PERMISSION } from "./turn-on";

/**
 * Turning a signing service on and off (docs/superpowers/specs/2026-12-21-signing-design.md, section 5; slice 7), Admin
 * only: on from Settings, Integrations, off from the service's own page. Off is refused, in words, while anything is
 * half done there, each with where to settle it. The service's settings, every signed form and its evidence are kept
 * either way: only its key in `plugins.on` changes, audited in the same transaction. Nothing is asked of the service.
 *
 * Both take the row of `plugins.on` first, FOR UPDATE. Whatever stores a document of the service holds that row FOR
 * SHARE to its own end (stillOn(), src/lib/forms/service.ts), so no document is stored between the count and the off.
 */
type Op = { actor: Actor; ip: string | null };
type Refused = { ok: false; errors: string[] };
const AGAIN: Refused = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };

const lockPluginsOn = (tx: Tx) => tx.select({ value: setting.value }).from(setting).where(eq(setting.key, PLUGINS_ON_KEY)).for("update");

export async function turnOnSigning(key: string, o: Op): Promise<{ ok: true } | Refused> {
  const plugin = signingPlugins().find((p) => p.key === key);
  if (!plugin) return AGAIN;
  return db.transaction(async (tx) => {
    const [row] = await lockPluginsOn(tx);
    const on = await pluginsOn(tx), already = on.find((p) => p.kind === "signing");
    if (already) return { ok: false as const, errors: [already.key === key ? `${plugin.name} is on already.` : `${already.name} is on. One signing service is on at a time.`] };
    const before = on.map((p) => p.key), after = [...before, key];
    if (row) await tx.update(setting).set({ value: after, updatedAt: new Date() }).where(eq(setting.key, PLUGINS_ON_KEY));
    else await tx.insert(setting).values({ key: PLUGINS_ON_KEY, value: after });
    await writeAudit({ actor: o.actor, action: "plugins.signing.on", permission: TURN_ON_PERMISSION, targetType: "setting", targetId: PLUGINS_ON_KEY,
      before: { on: before }, after: { on: after }, ip: o.ip }, tx);
    return { ok: true as const };
  });
}

/** What is half done in this service, counted in one statement, so a form moving from one state to the next is counted once. */
export async function signingBlockers(key: string, tx: Tx | typeof db = db): Promise<TurnOffBlocker[]> {
  const name = signingPlugins().find((p) => p.key === key)?.name ?? key;
  const rows = await tx.execute<{ waiting: number; sealing: number; unkept: number; withdrawing: number }>(sql`
    SELECT count(*) FILTER (WHERE state = 'waiting' OR (state = 'not_opened' AND preparing_at >= now() - ${CLAIM_MS} * interval '1 millisecond'))::int AS waiting,
      count(*) FILTER (WHERE state = 'signed')::int AS sealing,
      count(*) FILTER (WHERE state = 'complete' AND evidence_owed)::int AS unkept,
      (SELECT count(*) FROM form_withdrawal WHERE signed_in = ${key})::int AS withdrawing
    FROM signature_request WHERE signed_in = ${key} AND document_id IS NOT NULL`);
  const n = Array.from(rows as Iterable<{ waiting: number; sealing: number; unkept: number; withdrawing: number }>)[0]!;
  const health = { href: "/staff/settings/health", label: "Open Health" };
  const blockers: TurnOffBlocker[] = [];
  if (n.waiting > 0) blockers.push({ key: "waiting", fix: { href: "/staff/forms", label: "Open Signed forms" },
    words: `${n.waiting === 1 ? `1 form is waiting for a signature in ${name}. Wait for it to be signed, or start it again` : `${n.waiting} forms are waiting for a signature in ${name}. Wait for them to be signed, or start them again`} on Signed forms, then try again.` });
  if (n.sealing > 0) blockers.push({ key: "sealing", fix: health,
    words: `${n.sealing === 1 ? `1 signed form is still being sealed by ${name}. Wait for it` : `${n.sealing} signed forms are still being sealed by ${name}. Wait for them`}, then try again.` });
  if (n.unkept > 0) blockers.push({ key: "unkept", fix: health,
    words: `${n.unkept === 1 ? "1 signed form's copy isn't kept in the portal yet. Wait for it" : `${n.unkept} signed forms' copies aren't kept in the portal yet. Wait for them`}, then try again.` });
  if (n.withdrawing > 0) blockers.push({ key: "withdrawing", fix: health,
    words: `${n.withdrawing === 1 ? `1 document is still to be withdrawn from ${name}. Wait for it` : `${n.withdrawing} documents are still to be withdrawn from ${name}. Wait for them`}, then try again.` });
  return blockers;
}

/** How many forms of the season parents see, or of one made after it, use this service: each reads "Not ready yet" once it is off. */
export async function formsUsing(key: string): Promise<number> {
  const rows = await db.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM requirement r JOIN season_step st ON st.id = r.step_id JOIN season s ON s.id = st.season_id
    WHERE r.kind = 'form' AND r.form IS NOT NULL AND coalesce(r.form->>'signedIn', 'documenso') = ${key}
      AND (s.is_current OR s.created_at > coalesce((SELECT created_at FROM season WHERE is_current), '-infinity'::timestamptz))`);
  return Array.from(rows as Iterable<{ n: number }>)[0]!.n;
}

export async function turnOffSigning(key: string, o: Op): Promise<{ ok: true; name: string } | (Refused & { blockers?: TurnOffBlocker[] })> {
  return db.transaction(async (tx) => {
    const [row] = await lockPluginsOn(tx);
    const plugin = await signingProvider(tx);
    if (!row || !plugin || plugin.key !== key) return AGAIN;
    await withdrawAbandoned(tx, key, o);
    const blockers = await signingBlockers(key, tx);
    if (blockers.length > 0) return { ok: false as const, errors: blockers.map((b) => b.words), blockers };
    const before = Array.isArray(row.value) ? (row.value as string[]) : [], after = before.filter((k) => k !== key);
    await tx.update(setting).set({ value: after, updatedAt: new Date() }).where(eq(setting.key, PLUGINS_ON_KEY));
    await writeAudit({ actor: o.actor, action: "plugins.signing.off", permission: TURN_ON_PERMISSION, targetType: "setting", targetId: PLUGINS_ON_KEY,
      before: { on: before }, after: { on: after }, ip: o.ip }, tx);
    return { ok: true as const, name: plugin.name };
  });
}

/**
 * A document an open began and never finished (the portal stopped in the middle): no guardian was ever given it, and
 * only the next open would settle it. It is handed to the worker to withdraw, so it can't be left behind in a service
 * that is off, and turning off waits for that as for any other withdrawal.
 */
async function withdrawAbandoned(tx: Tx, key: string, o: Op): Promise<void> {
  const left = await tx.select().from(signatureRequest).where(and(eq(signatureRequest.signedIn, key), eq(signatureRequest.state, "not_opened"), isNotNull(signatureRequest.documentId),
    or(isNull(signatureRequest.preparingAt), lt(signatureRequest.preparingAt, new Date(Date.now() - CLAIM_MS))))).for("update");
  for (const row of left) {
    await tx.insert(formWithdrawal).values({ signedIn: key, documentId: row.documentId!, anySigned: false }).onConflictDoNothing();
    await tx.update(signatureRequest).set({ ...NO_DOCUMENT, preparingAt: null, updatedAt: new Date() }).where(eq(signatureRequest.id, row.id));
    await writeAudit({ actor: o.actor, action: "form.document.withdraw", permission: TURN_ON_PERMISSION, targetType: "signature_request", targetId: row.id, ip: o.ip,
      before: { documentId: row.documentId, signedIn: key }, after: { reason: "Never finished being made" } }, tx);
  }
}
