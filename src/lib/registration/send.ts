// Parent-facing (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts): the page the emailed link opens, and its
// one press, Send to the club (docs/superpowers/specs/2026-12-21-family-registration-design.md, sections 3 and 6). No
// session: the link is the guard. What is typed is kept as a registration for staff to look at. It makes and changes no
// family, student or person, and reads none, so the visitor can't learn whether any is in the portal.
import "server-only";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { registration, registrationAsk, registrationStudent } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { checkRecordName } from "@/lib/families/names";
import { guardianEmail, personName } from "@/lib/parents/guardian-input";
import { takeRateLimit } from "@/lib/parents/rate-limit";
import { isLinkToken } from "@/lib/parents/signin-links";
import { hashAskToken } from "./ask";
import { REGISTER_COPY } from "./copy";
import { tooManyWaiting } from "./link";
import { MAX_STUDENTS, type RegistrationForm } from "./rules";

const ANON: Actor = { door: "parent", id: null, label: null };
/** The most any one field may hold as sent. */
const FIELD_MAX = 400;

/** The confirmed address behind an emailed link that can still be used, or null, the same for a used, an old and an unknown one. Writes nothing. */
export async function askedAddress(token: unknown, o: { tx?: Tx; now?: Date } = {}): Promise<{ id: string; email: string } | null> {
  if (!isLinkToken(token)) return null;
  const q = (o.tx ?? db).select({ id: registrationAsk.id, email: registrationAsk.email }).from(registrationAsk)
    .where(and(eq(registrationAsk.tokenHash, hashAskToken(token)), isNull(registrationAsk.usedAt), gt(registrationAsk.expiresAt, o.now ?? new Date())));
  const [row] = o.tx ? await q.for("update") : await q;
  return row ?? null;
}

const text = (v: unknown): v is string => typeof v === "string" && v.length <= FIELD_MAX;
/** The form as the browser sent it, or null for anything its page couldn't have sent. */
function readForm(v: unknown): RegistrationForm | null {
  if (typeof v !== "object" || v === null) return null;
  const f = v as Record<string, unknown>;
  if (!text(f.name) || !text(f.familyName) || !text(f.otherName) || !text(f.otherEmail)) return null;
  if (!Array.isArray(f.students) || f.students.length > MAX_STUDENTS || !f.students.every(text)) return null;
  return { name: f.name, familyName: f.familyName, students: f.students, otherName: f.otherName, otherEmail: f.otherEmail };
}

type Checked = { name: string; familyName: string; students: string[]; other: { name: string; email: string } | null };
/** The form's names and addresses by the portal's own rules, or every mistake in words. */
function checkForm(f: RegistrationForm, ownEmail: string): { ok: true; form: Checked } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const name = personName(f.name), familyName = checkRecordName(f.familyName);
  if (name === null) errors.push(REGISTER_COPY.needName);
  if (!familyName.ok) errors.push(REGISTER_COPY.needFamilyName);
  const students = f.students.filter((s) => s.trim() !== "").map(checkRecordName);
  if (students.length === 0) errors.push(REGISTER_COPY.needStudent);
  if (students.some((s) => !s.ok)) errors.push(REGISTER_COPY.studentName);
  let other: Checked["other"] = null;
  if (f.otherName.trim() || f.otherEmail.trim()) {
    const otherName = personName(f.otherName), otherEmail = guardianEmail(f.otherEmail);
    if (otherName === null) errors.push(REGISTER_COPY.needOtherName);
    if (otherEmail === null) errors.push(REGISTER_COPY.needOtherEmail);
    if (otherEmail !== null && otherEmail === ownEmail) errors.push(REGISTER_COPY.sameEmail);
    if (otherName !== null && otherEmail !== null) other = { name: otherName, email: otherEmail };
  }
  if (errors.length || name === null || !familyName.ok) return { ok: false, errors };
  return { ok: true, form: { name, familyName: familyName.name, students: students.flatMap((s) => (s.ok ? [s.name] : [])), other } };
}

/** `spent`: the link can't be used, whatever the reason. `full`: as many wait as may, and the link still works. */
export type SendAnswer = { ok: true } | { ok: false; state: "spent" | "full" } | { ok: false; errors: string[] };

/**
 * The press. Anything without a link's shape is refused uncounted. Then the limits, per IP address first (skipped when it
 * is unknown) and then per link, each taken before anything is read, so being over one says nothing of the link. Then the
 * link, the form's own mistakes, and one transaction: a lock that counts sends one at a time, whether registration is
 * full, the link's row held and read again, the registration with its students, every link this address still has used up,
 * and the audit row (`registration.sent`), which holds counts and no name.
 */
export async function sendRegistration(token: unknown, raw: unknown, o: { ip: string | null }): Promise<SendAnswer> {
  if (!isLinkToken(token)) return { ok: false, state: "spent" };
  const refused = (after: Record<string, unknown>) => writeAudit({ actor: ANON, action: "registration.refused", after, ip: o.ip });
  for (const [kind, limit, subject] of [["register_send_ip", "ip", o.ip], ["register_send_token", "token", hashAskToken(token)]] as const) {
    if (subject === null) continue;
    const take = await takeRateLimit(kind, subject);
    if (take === "taken") continue;
    if (take === "first_refusal") await refused({ reason: "rate_limited", limit });
    return { ok: false, errors: [REGISTER_COPY.tooMany] };
  }
  const asked = await askedAddress(token);
  if (!asked) { await refused({ reason: "link" }); return { ok: false, state: "spent" }; }
  const form = readForm(raw);
  if (!form) return { ok: false, errors: [REGISTER_COPY.notFromPage] };
  const checked = checkForm(form, asked.email);
  if (!checked.ok) return checked;
  const f = checked.form;
  return db.transaction(async (tx): Promise<SendAnswer> => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('booster.registration.send'))`);
    if (await tooManyWaiting(tx)) return { ok: false, state: "full" };
    const now = await askedAddress(token, { tx });
    if (!now) return { ok: false, state: "spent" };
    const [made] = await tx.insert(registration).values({ email: now.email, name: f.name, familyName: f.familyName, otherName: f.other?.name ?? null, otherEmail: f.other?.email ?? null })
      .returning({ id: registration.id });
    await tx.insert(registrationStudent).values(f.students.map((name, i) => ({ registrationId: made!.id, position: i + 1, name })));
    await tx.update(registrationAsk).set({ usedAt: new Date() }).where(and(eq(registrationAsk.email, now.email), isNull(registrationAsk.usedAt)));
    await writeAudit({ actor: ANON, action: "registration.sent", targetType: "registration", targetId: made!.id, after: { students: f.students.length, otherGuardian: f.other !== null }, ip: o.ip }, tx);
    return { ok: true };
  });
}
