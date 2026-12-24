import "server-only";
import { and, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { setting, signatureRequest } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { CLAIM_MS, NO_DOCUMENT, requestRecords } from "@/lib/forms/requests";
import { leaveToWithdraw } from "@/lib/forms/withdrawals";
import { loadMatrix } from "@/lib/signed-forms/matrix";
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

/**
 * The requests Signed forms leads to: the current season's, for active families and the students each form is asked of.
 * One outside them (an earlier season's, a student who left) is settled by nobody's visit, so a form there still
 * waiting is withdrawn by the press when nobody has signed it, and linked to by itself when someone has.
 */
async function requestsShown(): Promise<string[]> {
  const matrix = await loadMatrix({ formId: null, state: null, search: "" });
  return (matrix?.families ?? []).flatMap((f) => f.rows.flatMap((r) => r.cells.flatMap((c) => (c.requestId ? [c.requestId] : []))));
}

type Counts = { waiting: number; waiting_id: string | null; left: number; left_id: string | null; sealing: number; unkept: number; withdrawing: number };

/** What is half done in this service, for its page to say before anyone presses. */
export const signingBlockers = async (key: string): Promise<TurnOffBlocker[]> => blockersOf(db, key, await requestsShown(), new Date(), false);

/**
 * Counted in one statement, so a form moving from one state to the next is counted once. `pressed`: the press has
 * withdrawn the unsigned forms nobody asks for any more, so one still there is new and holds it up; the page, drawn
 * before, leaves them out, or its button would never be drawn.
 */
async function blockersOf(tx: Tx | typeof db, key: string, shown: string[], now: Date, pressed: boolean): Promise<TurnOffBlocker[]> {
  const name = signingPlugins().find((p) => p.key === key)?.name ?? key;
  const held = sql`preparing_at >= ${new Date(now.getTime() - CLAIM_MS).toISOString()}::timestamptz`;
  const asked = sql`id::text IN (SELECT jsonb_array_elements_text(${JSON.stringify(shown)}::jsonb))`;
  const signed = sql`EXISTS (SELECT 1 FROM jsonb_array_elements(signers) s WHERE s->>'signedAt' IS NOT NULL)`;
  const waiting = sql`((state = 'not_opened' AND ${held}) OR (state = 'waiting' AND (${asked} OR ${held} OR (${pressed} AND NOT ${signed}))))`;
  const rows = await tx.execute<Counts>(sql`
    SELECT count(*) FILTER (WHERE ${waiting})::int AS waiting,
      (array_agg(id::text ORDER BY created_at, id) FILTER (WHERE ${waiting}))[1] AS waiting_id,
      count(*) FILTER (WHERE state = 'waiting' AND ${signed} AND NOT ${asked} AND (${held}) IS NOT TRUE)::int AS left,
      (array_agg(id::text ORDER BY created_at, id) FILTER (WHERE state = 'waiting' AND ${signed} AND NOT ${asked} AND (${held}) IS NOT TRUE))[1] AS left_id,
      count(*) FILTER (WHERE state = 'signed')::int AS sealing,
      count(*) FILTER (WHERE state = 'complete' AND evidence_owed)::int AS unkept,
      (SELECT count(*) FROM form_withdrawal WHERE signed_in = ${key})::int AS withdrawing
    FROM signature_request WHERE signed_in = ${key} AND document_id IS NOT NULL`);
  const n = Array.from(rows as Iterable<Counts>)[0]!;
  const health = { href: "/staff/settings/health", label: "Open Health" };
  const blockers: TurnOffBlocker[] = [];
  if (n.waiting > 0) blockers.push({ key: "waiting", fix: n.waiting === 1 ? { href: `/staff/forms/requests/${n.waiting_id}`, label: "Open the form" } : { href: "/staff/forms", label: "Open Signed forms" },
    words: n.waiting === 1 ? `1 form is waiting for a signature in ${name}. Wait for it to be signed, or start it again, then try again.`
      : `${n.waiting} forms are waiting for a signature in ${name}. Wait for them to be signed, or start them again on Signed forms, then try again.` });
  if (n.left > 0) blockers.push({ key: "left", fix: { href: `/staff/forms/requests/${n.left_id}`, label: n.left === 1 ? "Open the form" : "Open the first form" },
    words: n.left === 1 ? `1 form the club no longer asks for is waiting for another guardian's signature in ${name}. Start it again, then try again.`
      : `${n.left} forms the club no longer asks for are waiting for another guardian's signature in ${name}. Start each one again, then try again.` });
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
  const shown = await requestsShown(); // before the lock: it reads the whole season
  return db.transaction(async (tx) => {
    const [row] = await lockPluginsOn(tx);
    const plugin = await signingProvider(tx), now = new Date();
    if (!row || !plugin || plugin.key !== key) return AGAIN;
    await withdrawAbandoned(tx, key, shown, now, o);
    const blockers = await blockersOf(tx, key, shown, now, true);
    if (blockers.length > 0) return { ok: false as const, errors: blockers.map((b) => b.words), blockers };
    const before = Array.isArray(row.value) ? (row.value as string[]) : [], after = before.filter((k) => k !== key);
    await tx.update(setting).set({ value: after, updatedAt: new Date() }).where(eq(setting.key, PLUGINS_ON_KEY));
    await writeAudit({ actor: o.actor, action: "plugins.signing.off", permission: TURN_ON_PERMISSION, targetType: "setting", targetId: PLUGINS_ON_KEY,
      before: { on: before }, after: { on: after }, ip: o.ip }, tx);
    return { ok: true as const, name: plugin.name };
  });
}

/**
 * What turning the service off with work half done there leaves behind: `unfinished`, forms out for signing or being
 * sealed, whose signatures so far are lost to the portal; `copies`, signed forms whose signed copy isn't kept here.
 */
export type LeftBehind = { unfinished: number; copies: number };
export async function leftBehind(key: string, tx: Tx | typeof db = db): Promise<LeftBehind> {
  const rows = await tx.execute<LeftBehind>(sql`
    SELECT count(*) FILTER (WHERE state IN ('waiting', 'signed'))::int AS unfinished,
      count(*) FILTER (WHERE state = 'complete' AND evidence_owed)::int AS copies
    FROM signature_request WHERE signed_in = ${key} AND document_id IS NOT NULL`);
  const n = Array.from(rows as Iterable<LeftBehind>)[0]!;
  return { unfinished: n.unfinished, copies: n.copies };
}

/**
 * Turns the service off without waiting for what is half done there (the owner's decision of 2026-12-22): a club whose
 * service is gone for good, or lost a document, could otherwise never turn it off. `agreed` is what the dialog said is
 * left behind; if that changed since, nothing happens. Nothing is asked of the service: every document stays there, each
 * unfinished form goes back to not opened, and a signed form still counts, its copy still owed should the service be on
 * again. A document with a signature on it is then taken up again by the next open, as one an earlier try left behind.
 */
export async function turnOffSigningAnyway(key: string, agreed: LeftBehind, o: Op): Promise<{ ok: true; name: string } | Refused> {
  return db.transaction(async (tx) => {
    const [row] = await lockPluginsOn(tx);
    const plugin = await signingProvider(tx), now = new Date();
    if (!row || !plugin || plugin.key !== key) return AGAIN;
    const open = await tx.select().from(signatureRequest).where(and(eq(signatureRequest.signedIn, key), inArray(signatureRequest.state, ["not_opened", "waiting", "signed"]), isNotNull(signatureRequest.documentId)))
      .orderBy(signatureRequest.id).for("update");
    const left = await leftBehind(key, tx);
    if (left.unfinished !== agreed.unfinished || left.copies !== agreed.copies) return { ok: false as const, errors: ["What is waiting changed since this page was opened. Reload the page and look again."] };
    for (const r of open) {
      await tx.update(signatureRequest).set({ ...NO_DOCUMENT, preparingAt: null, updatedAt: now }).where(eq(signatureRequest.id, r.id));
      await writeAudit({ actor: o.actor, action: "forms.request.restart", permission: TURN_ON_PERMISSION, targetType: "signature_request", targetId: r.id, ip: o.ip,
        before: { state: r.state, signedIn: key, documentId: r.documentId, documentStatus: r.documentStatus, signers: r.signers.map((s) => ({ parentId: s.parentId || null, name: s.name, signedAt: s.signedAt })), ...requestRecords(r) },
        after: { state: "not_opened", reason: "turned_off_anyway", withdrawn: "left_there" } }, tx);
    }
    const before = Array.isArray(row.value) ? (row.value as string[]) : [], after = before.filter((k) => k !== key);
    await tx.update(setting).set({ value: after, updatedAt: now }).where(eq(setting.key, PLUGINS_ON_KEY));
    await writeAudit({ actor: o.actor, action: "plugins.signing.off", permission: TURN_ON_PERMISSION, targetType: "setting", targetId: PLUGINS_ON_KEY,
      before: { on: before }, after: { on: after, anyway: left }, ip: o.ip }, tx);
    return { ok: true as const, name: plugin.name };
  });
}

/**
 * Hands the worker the documents only a visit that may never come would settle, so none is left behind in a service
 * that is off; turning off waits for that as for any other withdrawal. They are the ones an open began and never
 * finished (the portal stopped in the middle; no guardian was given it), and the ones out for signing that nobody has
 * signed and the club no longer asks for (requestsShown()).
 */
async function withdrawAbandoned(tx: Tx, key: string, shown: string[], now: Date, o: Op): Promise<void> {
  const rows = await tx.select().from(signatureRequest).where(and(eq(signatureRequest.signedIn, key), inArray(signatureRequest.state, ["not_opened", "waiting"]), isNotNull(signatureRequest.documentId),
    or(isNull(signatureRequest.preparingAt), lt(signatureRequest.preparingAt, new Date(now.getTime() - CLAIM_MS))))).orderBy(signatureRequest.id).for("update");
  const asked = new Set(shown);
  for (const row of rows) {
    if (row.state === "waiting" && (asked.has(row.id) || row.signers.some((s) => s.signedAt !== null))) continue;
    await leaveToWithdraw(tx, { signedIn: key, documentId: row.documentId!, anySigned: false, reason: row.state === "waiting" ? "not_asked_for" : "never_finished" });
    await tx.update(signatureRequest).set({ ...NO_DOCUMENT, preparingAt: null, updatedAt: new Date() }).where(eq(signatureRequest.id, row.id));
    await writeAudit({ actor: o.actor, action: "form.document.withdraw", permission: TURN_ON_PERMISSION, targetType: "signature_request", targetId: row.id, ip: o.ip,
      before: { state: row.state, documentId: row.documentId, signedIn: key, ...requestRecords(row) }, after: { reason: row.state === "waiting" ? "No longer asked for, and nobody had signed" : "Never finished being made" } }, tx);
  }
}
