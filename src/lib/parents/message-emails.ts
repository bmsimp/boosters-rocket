// Parent-facing (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts): whether a parent gets club messages by
// email (docs/superpowers/specs/2026-12-21-messages-next-design.md, sections 7 and 8). A person's own choice, for every
// family they guard, changed on Display for the session's own parent, or from the link at the end of every club message's
// email, with no session. It is about those emails alone: due dates, shifts, forms, calendar changes, codes and pushes
// are sent whatever it says. The mail itself is ../messages/mail.ts. Server only. Nobody is signed in here.
//
// The link holds the person's record id and a signature only this portal can make, so nothing is stored for one, it never
// runs out, and it works for someone who can no longer sign in. The signature is made for this one use: no other link's
// token is ever taken for one, nor one for theirs. A new BETTER_AUTH_SECRET ends every link sent before it.
import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { parent } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { env } from "@/env";
import { MESSAGE_EMAILS_COPY as COPY } from "./message-emails-copy";
import { takeRateLimit, type RateLimitTake } from "./rate-limit";
import { parentActor } from "./sessions";

export type MessageEmailsResult = { ok: true; message: string } | { ok: false; errors: string[] };

/** Whether this parent gets club messages by email. */
export async function getsMessageEmails(parentId: string): Promise<boolean> {
  const [p] = await db.select({ on: parent.messageEmails }).from(parent).where(eq(parent.id, parentId));
  return p?.on ?? true;
}

/** Saves the choice under the person's row lock, audited `parent.message_emails.change` with where it was made; one already so writes nothing. False with no such person. */
async function choose(tx: Tx, parentId: string, on: boolean, from: "display" | "email_link", ip: string | null): Promise<boolean> {
  const [p] = await tx.select({ id: parent.id, email: parent.email, on: parent.messageEmails }).from(parent).where(eq(parent.id, parentId)).for("update");
  if (!p) return false;
  if (p.on === on) return true;
  await tx.update(parent).set({ messageEmails: on, updatedAt: new Date() }).where(eq(parent.id, parentId));
  await writeAudit({ actor: parentActor(p), action: "parent.message_emails.change", targetType: "parent", targetId: p.id, before: { on: p.on }, after: { on, from }, ip }, tx);
  return true;
}

/** Display's Save, for the session's own parent. `on` comes from the browser: anything but true or false is refused. */
export async function saveMyMessageEmails(me: { parentId: string; ip: string | null }, on: unknown): Promise<MessageEmailsResult> {
  if (typeof on !== "boolean" || !(await db.transaction((tx) => choose(tx, me.parentId, on, "display", me.ip)))) return { ok: false, errors: [COPY.failed] };
  return { ok: true, message: on ? COPY.savedOn : COPY.savedOff };
}

/* ---- The link at the end of every club message's email ---- */

const sign = (id: Buffer): Buffer => createHmac("sha256", env.BETTER_AUTH_SECRET).update("club-message-emails:stop:").update(id).digest();
const ID_BYTES = 16, TOKEN = /^[A-Za-z0-9_-]{64}$/;

/** The person's own link: their record's id and its signature, the same in every email they are sent. */
export function stopEmailsLink(parentId: string): string {
  const id = Buffer.from(parentId.replaceAll("-", ""), "hex");
  return `${env.APP_URL.replace(/\/+$/, "")}/sign-in/stop-emails/${Buffer.concat([id, sign(id)]).toString("base64url")}`;
}

/** Whose link it is, or null for anything this portal didn't sign for this use. Asks the database nothing. */
function personOf(token: string): string | null {
  const raw = Buffer.from(token, "base64url");
  const id = raw.subarray(0, ID_BYTES);
  if (!timingSafeEqual(raw.subarray(ID_BYTES), sign(id))) return null;
  return id.toString("hex").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

/** Whether the page may ask its question. It says nothing of who the link is for, or of what they chose before. */
export const stopLinkWorks = (token: unknown): boolean => typeof token === "string" && TOKEN.test(token) && personOf(token) !== null;

/** What the limit per link counts under: keyed, so no count holds a link. */
const hashStopToken = (token: string): string => createHmac("sha256", env.BETTER_AUTH_SECRET).update(`stop-emails-link:${token}`).digest("hex");
const REFUSED: MessageEmailsResult = { ok: false, errors: [COPY.linkNoGood] };
const anon: Actor = { door: "parent", id: null, label: null };

/**
 * The page's one press. The token comes from the browser: one without its shape is refused uncounted and unrecorded. Then
 * the limits, per IP address first (skipped when it is unknown) and then per link, a full window audited once and naming
 * nobody. Every refusal is one sentence, its reason only in its audit row. Someone blocked, or in no family now, still
 * stops their emails; pressing again answers the same and writes nothing.
 */
export async function stopEmailsFromLink(token: unknown, o: { ip: string | null }): Promise<MessageEmailsResult> {
  if (typeof token !== "string" || !TOKEN.test(token)) return REFUSED;
  const refuse = (after: Record<string, unknown>) => writeAudit({ actor: anon, action: "parent.message_emails.link_refused", after, ip: o.ip });
  const byIp: RateLimitTake = o.ip === null ? "taken" : await takeRateLimit("stop_emails_ip", o.ip);
  const byLink: RateLimitTake = byIp === "taken" ? await takeRateLimit("stop_emails_token", hashStopToken(token)) : "refused";
  const parentId = personOf(token);
  for (const [take, limit] of [[byIp, "ip"], [byLink, "token"]] as const) {
    if (take === "taken") continue;
    if (take === "first_refusal") await refuse({ reason: "rate_limited", limit });
    return REFUSED;
  }
  if (parentId === null || !(await db.transaction((tx) => choose(tx, parentId, false, "email_link", o.ip)))) { await refuse({ reason: "unknown" }); return REFUSED; }
  return { ok: true, message: COPY.done };
}
