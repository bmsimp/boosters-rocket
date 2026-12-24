import { describe, it, expect, beforeEach, vi } from "vitest";

type Msg = { to: string; subject: string; text: string; html: string; replyTo?: string };
const mail = vi.hoisted(() => ({ outbox: [] as Msg[], during: null as ((m: Msg) => Promise<void>) | null }));
vi.mock("@/lib/mail/senders", () => ({ SMTP_PASSWORD_AAD: "mail:smtp-password", buildSender: async () => async (m: Msg) => { mail.outbox.push(m); await mail.during?.(m); } }));
const pushes = vi.hoisted(() => ({ sent: [] as string[] }));
vi.mock("@/lib/push/sender", () => ({ deliverPush: async (sub: { endpoint: string }) => { pushes.sent.push(sub.endpoint); return { ok: true }; } }));

import { asParent, asStaff, fromIp, renderPage, signedOut } from "../helpers/signed-in";
import { globSync, readFileSync } from "node:fs";
import { asc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, clubGroupMember, family, guardian, messageMail, parent, rateLimitEvent, setting, staffUser } from "@/lib/db/schema";
import { env } from "@/env";
import { saveMessageEmailsAction } from "@/app/(parent)/display/message-emails-actions";
import DisplayPage from "@/app/(parent)/display/page";
import { confirmEmailLinkAction, stopMessageEmailsAction } from "@/app/sign-in/password-actions";
import StopEmailsPage from "@/app/sign-in/stop-emails/[token]/page";
import { editMessageAction, postMessageAction } from "@/app/staff/(app)/messages/actions";
import EditMessagePage from "@/app/staff/(app)/messages/[id]/edit/page";
import NewMessagePage from "@/app/staff/(app)/messages/new/page";
import { checkTemplate } from "@/lib/email-templates/body";
import { clubMessage as template } from "@/lib/email-templates/catalog";
import { clubMessageMail } from "@/lib/mail/messages";
import { emailReach, familyReach, groupAddresses, sendMessageMail } from "@/lib/messages/mail";
import { emailLinkVerdict } from "@/lib/parents/email-link";
import { MESSAGE_EMAILS_COPY as COPY } from "@/lib/parents/message-emails-copy";
import { stopEmailsLink, stopLinkWorks } from "@/lib/parents/message-emails";
import { RATE_LIMITS } from "@/lib/parents/rate-limit";
import { turnOnMine } from "@/lib/push/mine";
import { sendPushes } from "@/lib/push/queue";
import { MESSAGES_SETTING } from "@/lib/settings/messages";
import { resetDb, seedGuardian, seedStaff, seedWorkingMail } from "../helpers/db";
import { seedClubGroup } from "../helpers/calendar";
import { unknownToken } from "../helpers/signin-links";
import { FAMILY_A, FAMILY_B, seedParentIn, seedSignedInParent, type SeededParent } from "../helpers/parent";

/**
 * A parent's own choice of club message emails, on Display and from the link at the end of each, and where an answer to
 * one goes (docs/superpowers/specs/2026-12-21-messages-next-design.md, sections 7 and 9, issue #281).
 */
vi.setConfig({ testTimeout: 30_000 });
/** Every source file under a folder, with forward slashes. */
const filesUnder = (dir: string) => globSync(`${dir}/**/*.{ts,tsx}`).map((f) => f.replaceAll("\\", "/"));
type Staff = { id: string; name: string; email: string };
const body = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Bring water." }] }] };
const refusal = { ok: false, errors: [COPY.linkNoGood] };
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(asc(auditLog.id));
const stopped = async () => (await db.select({ id: parent.id }).from(parent).where(eq(parent.messageEmails, false))).map((p) => p.id);
const stop = (...ids: string[]) => db.update(parent).set({ messageEmails: false }).where(inArray(parent.id, ids));
const queued = async () => (await db.select({ address: messageMail.address }).from(messageMail).where(eq(messageMail.status, "queued")).orderBy(asc(messageMail.address))).map((r) => r.address);
const tokenOf = (parentId: string) => stopEmailsLink(parentId).split("/").at(-1)!;
const linkIn = (text: string) => /Stop these emails:\n(\S+)\n/.exec(text)![1]!;

let admin: Staff, a: SeededParent, b: SeededParent, both: { id: string; email: string };
beforeEach(async () => {
  await resetDb();
  mail.outbox.length = 0; mail.during = null; pushes.sent.length = 0;
  admin = await seedStaff({ email: "admin@club.org", name: "Ada Admin", admin: true });
  a = await seedSignedInParent(FAMILY_A);
  b = await seedSignedInParent(FAMILY_B);
  const bo = (await seedParentIn({ familyQboId: FAMILY_A.family.qboId, name: "Bo Both", email: "bo.both@families.example" })).identity;
  await seedGuardian({ parentId: bo.parentId, familyQboId: FAMILY_B.family.qboId, status: "active" });
  both = { id: bo.parentId, email: "bo.both@families.example" };
  await db.insert(setting).values({ key: MESSAGES_SETTING, value: { emailAllowed: true } });
  await seedWorkingMail();
});
async function post(o: { groupIds?: string[]; family?: string; email?: boolean } = {}): Promise<string> {
  asStaff(admin);
  const r = await postMessageAction({ title: "Water", body, files: [], email: o.email ?? true,
    audience: o.family ? "family" : o.groupIds ? "groups" : "everyone", groupIds: o.groupIds ?? [], ...(o.family ? { familyId: o.family } : {}) });
  if (!r.ok) throw new Error(r.errors.join(" "));
  return r.id;
}

describe("the choice on Display", () => {
  it("is the session's own parent's, audited with where it was made, and once", async () => {
    asParent(a.identity);
    const page = await renderPage(DisplayPage);
    expect(page).toContain("Email me club messages");
    expect(page).toMatch(/<input[^>]*id="message-emails"[^>]*checked=""/);
    expect(await saveMessageEmailsAction(false)).toEqual({ ok: true, message: COPY.savedOff });
    expect(await saveMessageEmailsAction(false)).toEqual({ ok: true, message: COPY.savedOff });
    expect(await stopped()).toEqual([a.identity.parentId]);
    const off = await renderPage(DisplayPage);
    expect(off).not.toMatch(/<input[^>]*id="message-emails"[^>]*checked=""/);
    expect(await saveMessageEmailsAction(true)).toEqual({ ok: true, message: COPY.savedOn });
    const rows = await audits("parent.message_emails.change");
    expect(rows.map((r) => [r.actorId, r.targetId, r.before, r.after])).toEqual([
      [a.identity.parentId, a.identity.parentId, { on: true }, { on: false, from: "display" }],
      [a.identity.parentId, a.identity.parentId, { on: false }, { on: true, from: "display" }]]);
  });

  it("takes nothing but yes or no, and no one's id", async () => {
    asParent(a.identity);
    for (const bad of [undefined, null, "false", 0, { on: false, parentId: b.identity.parentId }, [b.identity.parentId]]) {
      expect(await saveMessageEmailsAction(bad)).toEqual({ ok: false, errors: [COPY.failed] });
    }
    // A second argument is a parent the action never reads.
    await (saveMessageEmailsAction as (...args: unknown[]) => Promise<unknown>)(false, b.identity.parentId);
    expect(await stopped()).toEqual([a.identity.parentId]);
    signedOut();
    await expect(saveMessageEmailsAction(false)).rejects.toThrow();
  });

  it("isn't there while the club emails no messages", async () => {
    await db.delete(setting).where(eq(setting.key, MESSAGES_SETTING));
    asParent(a.identity);
    expect(await renderPage(DisplayPage)).not.toContain("Email me club messages");
  });
});

describe("who is emailed", () => {
  it("leaves out a parent who stopped, in the queue and in every count staff see", async () => {
    const student = FAMILY_A.students[0]!.qboId;
    const group = await seedClubGroup("Tubas", [student]);
    expect(await db.select().from(clubGroupMember)).toHaveLength(1);
    const groupCount = async () => (await groupAddresses()).get(group)?.length ?? 0;
    expect([await emailReach(), await groupCount(), (await familyReach(a.identity.familyId)).addresses]).toEqual([3, 2, 2]);
    await stop(a.identity.parentId);
    expect([await emailReach(), await groupCount(), (await familyReach(a.identity.familyId)).addresses]).toEqual([2, 1, 1]);

    const id = await post();
    expect(await queued()).toEqual([both.email, b.spec.parent.email].sort());
    expect(await emailReach(id)).toBe(2);
    await db.delete(messageMail);
    await post({ groupIds: [group] });
    expect(await queued()).toEqual([both.email]);
    await db.delete(messageMail);
    await post({ family: String(a.identity.familyId) });
    expect(await queued()).toEqual([both.email]);
    await db.delete(messageMail);
    asStaff(admin);
    expect(await editMessageAction(id, { title: "Water, again", body, files: [], email: true })).toMatchObject({ ok: true });
    expect(await queued()).toEqual([both.email, b.spec.parent.email].sort());
  });

  it("reads it again just before each email: one who stops while it waits is sent nothing", async () => {
    await post();
    await stop(both.id);
    await sendMessageMail();
    expect(mail.outbox.map((m) => m.to).sort()).toEqual([a.spec.parent.email, b.spec.parent.email].sort());
    expect(await db.select().from(messageMail).where(eq(messageMail.address, both.email))).toEqual([]);
    expect((await audits("message.mail.sent"))[0]!.after).toEqual({ sent: 2, failed: 0, retrying: 0, dropped: 1 });
  });

  it("reads it for each email, not once for a run: one who stops, and a contact email changed, while the first is going out", async () => {
    const people = [[a.spec.parent.email, a.identity.parentId], [b.spec.parent.email, b.identity.parentId], [both.email, both.id]] as const;
    await post();
    let gone = "";
    mail.during = async (m) => {
      mail.during = null;
      const [address, id] = people.find(([to]) => to !== m.to)!;
      gone = address;
      await stop(id);
      await db.update(staffUser).set({ contactEmail: "office@club.org" }).where(eq(staffUser.id, admin.id));
    };
    await sendMessageMail();
    expect(mail.outbox.map((m) => m.replyTo)).toEqual([admin.email, "office@club.org"]);
    expect(mail.outbox.map((m) => m.to)).not.toContain(gone);
    expect((await audits("message.mail.sent"))[0]!.after).toEqual({ sent: 2, failed: 0, retrying: 0, dropped: 1 });
  });

  it("offers no box for a family none of whose parents gets them, and says why", async () => {
    const words = "No one in this family gets message emails. They&#x27;ll see it in the portal.";
    const familyId = String(a.identity.familyId);
    const id = await post({ family: familyId, email: false });
    asStaff(admin);
    const form = () => renderPage(NewMessagePage, { searchParams: { family: familyId } });
    expect(await form()).not.toContain(words);
    await stop(a.identity.parentId, both.id);
    for (const page of [await form(), await renderPage(EditMessagePage, { params: { id } })]) {
      expect(page).toContain(words);
      expect(page).not.toMatch(/type="checkbox"/);
    }
    await db.delete(setting).where(eq(setting.key, MESSAGES_SETTING));
    expect(await form()).not.toContain(words);
  });

  it("changes nothing of a push: the device of a parent who stopped still hears of the message", async () => {
    const endpoint = "https://fcm.googleapis.com/fcm/send/a";
    expect(await turnOnMine({ ...a.identity, ip: null }, { endpoint, keys: { p256dh: Buffer.alloc(65, 4).toString("base64url"), auth: Buffer.alloc(16, 9).toString("base64url") } }, undefined)).toMatchObject({ ok: true });
    await stop(a.identity.parentId);
    await post();
    await sendPushes();
    expect(pushes.sent).toEqual([endpoint]);
  });

  // Due dates, shifts, forms, calendar changes, codes and links: none of their code names the choice, so none of them can
  // stop. due-reminders, volunteer-reminders, signin-codes and calendar-mail.test.ts each send to a parent who stopped.
  it("is asked of by club messages' mail alone, and by what draws the choice", () => {
    const asks = filesUnder("src").filter((f) => /\.tsx?$/.test(f) && /messageEmails\b|message_emails\b|getsMessageEmails/.test(readFileSync(f, "utf8"))).sort();
    // The audit log's words name its actions, and ask nothing.
    expect(asks).toEqual(["src/app/(parent)/display/page.tsx", "src/lib/audit/actions.ts", "src/lib/db/schema.ts", "src/lib/messages/mail.ts", "src/lib/parents/message-emails.ts", "src/lib/push/offer.ts"]);
  });
});

describe("the link at the end of each email", () => {
  it("is each reader's own, in the text and the HTML, and stops that one person's emails for every family", async () => {
    await post();
    await sendMessageMail();
    const of = (to: string) => mail.outbox.find((m) => m.to === to)!;
    const ids = new Map([[a.spec.parent.email, a.identity.parentId], [b.spec.parent.email, b.identity.parentId], [both.email, both.id]]);
    expect(mail.outbox).toHaveLength(3);
    for (const m of mail.outbox) {
      const link = stopEmailsLink(ids.get(m.to)!);
      expect(linkIn(m.text)).toBe(link);
      expect(m.html).toContain(`<a href="${link}">Stop these emails</a>`);
      for (const [other, id] of ids) if (other !== m.to) expect(m.text + m.html).not.toContain(tokenOf(id));
    }
    expect(linkIn(of(both.email).text)).toMatch(new RegExp(`^${env.APP_URL.replace(/\/+$/, "")}/sign-in/stop-emails/[A-Za-z0-9_-]{64}$`));

    signedOut();
    const token = linkIn(of(both.email).text).split("/").at(-1)!;
    const before = await db.select().from(auditLog);
    const page = await renderPage(StopEmailsPage, { params: { token } });
    expect(page).toContain(COPY.question.replaceAll("'", "&#x27;"));
    expect(page).toContain(COPY.stop);
    expect(page).not.toMatch(/bo\.both|Bo Both/i);
    // A mail scanner opens links too: opening it changes and writes nothing.
    expect(await stopped()).toEqual([]);
    expect(await db.select().from(auditLog)).toEqual(before);
    expect(await db.select().from(rateLimitEvent)).toEqual([]);

    expect(await stopMessageEmailsAction(token)).toEqual({ ok: true, message: COPY.done });
    expect(await stopMessageEmailsAction(token)).toEqual({ ok: true, message: COPY.done });
    expect(await stopped()).toEqual([both.id]);
    expect((await audits("parent.message_emails.change")).map((r) => [r.actorId, r.targetId, r.after])).toEqual([[both.id, both.id, { on: false, from: "email_link" }]]);
    mail.outbox.length = 0;
    await post();
    await sendMessageMail();
    expect(mail.outbox.map((m) => m.to).sort()).toEqual([a.spec.parent.email, b.spec.parent.email].sort());
  });

  it("works for someone blocked or in no family now, who can't turn them off any other way", async () => {
    await db.update(parent).set({ blocked: true }).where(eq(parent.id, a.identity.parentId));
    await db.delete(guardian).where(eq(guardian.parentId, both.id));
    for (const id of [a.identity.parentId, both.id]) expect(await stopMessageEmailsAction(tokenOf(id))).toEqual({ ok: true, message: COPY.done });
    expect((await stopped()).sort()).toEqual([a.identity.parentId, both.id].sort());
  });

  it("gets one answer for anything else, on the page and from the press, its reason only in the audit log", async () => {
    const good = tokenOf(a.identity.parentId);
    const nobody = tokenOf("00000000-0000-4000-8000-000000000000");
    const swapped = Buffer.concat([Buffer.from(b.identity.parentId.replaceAll("-", ""), "hex"), Buffer.from(good, "base64url").subarray(16)]).toString("base64url");
    for (const bad of [swapped, unknownToken(), "short", `${good}x`, good.slice(1), "sample"]) {
      expect(stopLinkWorks(bad)).toBe(false);
      const page = await renderPage(StopEmailsPage, { params: { token: bad } });
      expect(page).toContain(COPY.linkNoGood.replaceAll("'", "&#x27;"));
      expect(page).toMatch(/<a [^>]*href="\/display"[^>]*>Open Display</);
      expect(page).not.toContain("<form");
      expect(await stopMessageEmailsAction(bad)).toEqual(refusal);
    }
    for (const bad of [null, undefined, 5, {}, [good]]) expect(await stopMessageEmailsAction(bad)).toEqual(refusal);
    // Signed, for a person who isn't there any more.
    expect(await stopMessageEmailsAction(nobody)).toEqual(refusal);
    expect(await stopped()).toEqual([]);
    const rows = await audits("parent.message_emails.link_refused");
    expect(rows.map((r) => [r.actorId, r.targetId, r.after])).toEqual([[null, null, { reason: "unknown" }], [null, null, { reason: "unknown" }]]);
  });

  it("opens nothing else, and no other link opens it", async () => {
    const token = tokenOf(a.identity.parentId);
    expect(await emailLinkVerdict(token)).not.toMatchObject({ ok: true });
    expect(await confirmEmailLinkAction(token)).toMatchObject({ ok: false });
    expect(await stopMessageEmailsAction(unknownToken())).toEqual(refusal);
  });

  it("is limited per IP address and per link, in the same words, a full window recorded once with no person, and no link kept", async () => {
    const token = tokenOf(a.identity.parentId);
    fromIp("203.0.113.9");
    for (let i = 0; i < RATE_LIMITS.stop_emails_token.max; i++) expect(await stopMessageEmailsAction(token)).toMatchObject({ ok: true });
    for (let i = 0; i < 3; i++) expect(await stopMessageEmailsAction(token)).toEqual(refusal);
    expect((await audits("parent.message_emails.link_refused")).map((r) => [r.actorId, r.after])).toEqual([[null, { reason: "rate_limited", limit: "token" }]]);
    for (let i = RATE_LIMITS.stop_emails_token.max + 3; i < RATE_LIMITS.stop_emails_ip.max; i++) await stopMessageEmailsAction(tokenOf(crypto.randomUUID()));
    expect(await stopMessageEmailsAction(tokenOf(b.identity.parentId))).toEqual(refusal);
    expect((await audits("parent.message_emails.link_refused")).at(-1)!.after).toEqual({ reason: "rate_limited", limit: "ip" });
    expect(await stopped()).toEqual([a.identity.parentId]);
    fromIp("203.0.113.10");
    expect(await stopMessageEmailsAction(tokenOf(b.identity.parentId))).toMatchObject({ ok: true });
    expect(JSON.stringify([await db.select().from(rateLimitEvent), await db.select().from(auditLog)])).not.toContain(token);
  });

  it("follows the club's own words, those saved before it was there too", () => {
    const saved = { subject: "News: {Message title}", body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hello from the band." }] }, ...template.body.content] } };
    expect(checkTemplate(template as never, saved as never)).toMatchObject({ ok: true });
    const brand = { clubName: "FZN Boosters", color: "#005102", templates: { club_message: saved } };
    const m = clubMessageMail(brand as never, "ana@example.com", { poster: "Dana", title: "Trip", update: false, body: { text: "Hi", html: "<p>Hi</p>" }, files: [], link: "https://p/messages/1", stop: "https://p/sign-in/stop-emails/t" });
    expect(m.subject).toBe("News: Trip");
    expect(m.text).toContain("Hello from the band.");
    expect(m.text.split("Stop these emails:\nhttps://p/sign-in/stop-emails/t")).toHaveLength(2);
    expect(m.html.split('<a href="https://p/sign-in/stop-emails/t">Stop these emails</a>')).toHaveLength(2);
  });
});

describe("where an answer goes", () => {
  it("to the address its poster shows families, read just before each send, and nowhere of theirs once they can't sign in", async () => {
    const dana = await seedStaff({ email: "dana@club.org", name: "Dana Reyes", admin: true });
    asStaff(dana);
    const send = async () => {
      mail.outbox.length = 0;
      asStaff(dana);
      const r = await postMessageAction({ title: "Water", body, files: [], email: true, audience: "everyone", groupIds: [] });
      expect(r).toMatchObject({ ok: true });
      return async () => { await sendMessageMail(); return [...new Set(mail.outbox.map((m) => m.replyTo))]; };
    };
    expect(await (await send())()).toEqual(["dana@club.org"]);
    const waiting = await send();
    await db.update(staffUser).set({ contactEmail: "uniforms@club.org" }).where(eq(staffUser.id, dana.id));
    expect(await waiting()).toEqual(["uniforms@club.org"]);
    const left = await send();
    await db.update(staffUser).set({ status: "disabled" }).where(eq(staffUser.id, dana.id));
    expect(await left()).toEqual([undefined]);
    expect(mail.outbox).toHaveLength(3);
  });

  it("is set by club messages' mail alone", () => {
    const sets = filesUnder("src/lib").filter((f) => /\.ts$/.test(f) && /replyTo/.test(readFileSync(f, "utf8"))).sort();
    expect(sets).toEqual(["src/lib/mail/graph.ts", "src/lib/mail/messages.ts", "src/lib/mail/smtp.ts", "src/lib/mail/types.ts", "src/lib/messages/mail.ts"]);
    // Its one maker there: the comment above it, its option, and the line that passes it on.
    expect(readFileSync("src/lib/mail/messages.ts", "utf8").match(/replyTo/g)!.length).toBe(5);
  });
});

it("keeps a family's name out of every row this writes", async () => {
  await db.update(family).set({ name: "Brackenmoor" }).where(eq(family.id, a.identity.familyId));
  await stopMessageEmailsAction(tokenOf(a.identity.parentId));
  expect(JSON.stringify(await audits("parent.message_emails.change"))).not.toContain("Brackenmoor");
});
