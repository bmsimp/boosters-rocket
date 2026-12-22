import { describe, it, expect, vi, beforeEach } from "vitest";
import { asParent, asStaff, pageOutcome, renderPage } from "../helpers/signed-in";

// A parent asks the club to add another guardian, and staff answer (issue #275,
// docs/superpowers/specs/2026-12-21-guardian-requests-design.md, "The tests that hold it"). Mail is sent nowhere: into
// this outbox, or refused while `down`. addGuardian() is the real one, unless a test puts an answer in its place.
const mail = vi.hoisted(() => ({ outbox: [] as { to: string; subject: string; text: string; html: string }[], down: false }));
vi.mock("@/lib/mail/senders", () => ({ SMTP_PASSWORD_AAD: "mail:smtp-password",
  buildSender: async () => async (m: { to: string; subject: string; text: string; html: string }) => { if (mail.down) throw new Error("down"); mail.outbox.push(m); } }));
const add = vi.hoisted(() => ({ instead: null as null | (() => Promise<unknown>) }));
vi.mock("@/lib/parents/guardians", async (original) => {
  const m = await original<typeof import("@/lib/parents/guardians")>();
  return { ...m, addGuardian: (...a: Parameters<typeof m.addGuardian>) => (add.instead ? add.instead() : m.addGuardian(...a)) as ReturnType<typeof m.addGuardian> };
});

import { and, asc, eq, ne } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog, family, guardian, guardianRequest, parent, parentAuthSession } from "@/lib/db/schema";
import { AccessDenied } from "@/lib/guards";
import type { ParentIdentity } from "@/lib/auth/resolve";
import { askForGuardian, myGuardianRequests } from "@/lib/parents/guardian-requests";
import { addFromRequest, listRequests } from "@/lib/parents/guardian-request-answers";
import { addGuardian } from "@/lib/parents/guardians";
import { askForGuardianAction, takeBackRequestAction } from "@/app/(parent)/family/guardian-actions";
import FamilyPage from "@/app/(parent)/family/page";
import { addRequestedGuardianAction, declineRequestAction } from "@/app/staff/(app)/roster/requests/actions";
import RequestsPage from "@/app/staff/(app)/roster/requests/page";
import RequestPage from "@/app/staff/(app)/roster/requests/[id]/page";
import { addRefused, BLOCKED_WORDS, INACTIVE_WORDS } from "@/app/staff/(app)/parents/guardian-words";
import { accountingOff, resetDb, seedParent, seedStaff, seedWorkingMail } from "../helpers/db";
import { FAMILY_A, FAMILY_B, seedParentIn, seedTwoFamilies, type SeededParent } from "../helpers/parent";
import { seedGuardianRequest } from "../helpers/guardian-requests";
import { holdTheRosterLock } from "../helpers/reconcile";
import { seedParentSettings } from "../helpers/roster-cache";
import { staffWith } from "../helpers/roster-writes";

const DAY = 86_400_000;
const SENT = { ok: true, message: "Sent. The club will look at it." };
const TWO = "You have two requests waiting. Take one back, or wait for the club to answer.";
const NOT_FROM_PAGE = "That didn't go through. Reload the page and try again.";
const R = "Roster.Family.ReadWrite";
const audits = async (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).orderBy(asc(auditLog.id));
const allAudits = async () => (await db.select({ id: auditLog.id }).from(auditLog)).length;
const row = async (id: string) => (await db.select().from(guardianRequest).where(eq(guardianRequest.id, id)))[0]!;
const guardiansOf = async (who: ParentIdentity) => (await db.select({ email: parent.email }).from(guardian).innerJoin(parent, eq(parent.id, guardian.parentId))
  .where(and(eq(guardian.familyId, who.familyId), ne(guardian.status, "disabled")))).map((r) => r.email).sort();
const text = (html: string) => html.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replaceAll("&amp;", "&").replace(/\s+/g, " ").replace(/ ([.,?])/g, "$1");
const requestPage = async (id: string) => text(await renderPage(RequestPage, { params: { id } }));

let a: SeededParent, b: SeededParent;
beforeEach(async () => {
  await resetDb();
  mail.outbox.length = 0; mail.down = false; add.instead = null;
  ({ a, b } = await seedTwoFamilies());
  await seedWorkingMail();
});
/** Only the asks a test makes: the seeded ones are another test's. */
const noRequests = () => db.delete(guardianRequest);

it("both actions of a parent refuse a visitor with no parent session, staff included", async () => {
  asStaff(await seedStaff({ email: "admin@club.org", admin: true }));
  await expect(askForGuardianAction("Sam", "sam@example.com")).rejects.toThrow(AccessDenied);
  await expect(takeBackRequestAction(a.requests!.waitingId)).rejects.toThrow(AccessDenied);
  expect((await row(a.requests!.waitingId)).state).toBe("waiting");
});

describe("a parent asks", () => {
  beforeEach(async () => { await noRequests(); asParent(a.identity); });

  it("stores the ask in the session's family with its audit row, gives nobody anything and emails nobody", async () => {
    const before = await guardiansOf(a.identity);
    expect(await askForGuardianAction("  Sam   Rivera ", " Sam@Example.com ")).toEqual(SENT);
    const [r] = await db.select().from(guardianRequest);
    expect(r).toMatchObject({ familyId: a.identity.familyId, askedBy: a.identity.parentId, email: "sam@example.com", state: "waiting", note: null, answeredBy: null, answeredAt: null });
    expect(r!.name).toMatch(/^Sam +Rivera$/);
    expect(await audits("parent.guardian.asked")).toMatchObject([{ door: "parent", actorId: a.identity.parentId, targetType: "family", targetId: String(a.identity.familyId),
      after: { requestId: r!.id, email: "sam@example.com" }, ip: "203.0.113.50" }]);
    expect(await guardiansOf(a.identity)).toEqual(before);
    expect(await db.select().from(parent).where(eq(parent.email, "sam@example.com"))).toEqual([]);
    expect(mail.outbox).toEqual([]);
  });

  it("answers word for word the same for an address nobody has, a parent's, a blocked parent's and this family's own guardian's", async () => {
    await seedParent({ name: "Blocked Person", email: "blocked@example.com", blocked: true });
    await seedParentIn({ familyQboId: FAMILY_A.family.qboId, name: "Other Guardian", email: "other@example.com" });
    for (const email of ["nobody@example.com", b.spec.parent.email, "blocked@example.com", "other@example.com"]) {
      await noRequests();
      expect(await askForGuardianAction("Sam Rivera", email), email).toEqual(SENT);
      expect(await db.select().from(guardianRequest), email).toHaveLength(1);
    }
  });

  it("refuses what can't be right in words of its own, storing nothing", async () => {
    const refused = (words: string) => ({ ok: false, errors: [words], refusal: true });
    expect(await askForGuardianAction("   ", "sam@example.com")).toEqual(refused("Give their name, up to 100 characters."));
    expect(await askForGuardianAction("n".repeat(101), "sam@example.com")).toEqual(refused("Give their name, up to 100 characters."));
    expect(await askForGuardianAction("Sam", "not an address")).toEqual(refused("That isn't an email address the club can use. Check it and try again."));
    expect(await askForGuardianAction("Sam", a.spec.parent.email.toUpperCase())).toEqual(refused("That's your own email. Use theirs."));
    for (const bad of [undefined, null, 7, {}, ["Sam"]]) {
      expect(await askForGuardianAction(bad as never, "sam@example.com")).toMatchObject({ ok: false });
      expect(await askForGuardianAction("Sam", bad as never)).toMatchObject({ ok: false });
    }
    expect(await db.select().from(guardianRequest)).toEqual([]);
    expect(await audits("parent.guardian.asked")).toEqual([]);
    // None of them used up one of the day's five.
    expect(await askForGuardianAction("Sam", "sam@example.com")).toEqual(SENT);
    expect(await askForGuardianAction("Sammy", "SAM@example.com")).toEqual(refused("You've already asked for this person."));
  });

  it("lets two wait at once and five go in a day, and two presses at the same moment can't pass either", async () => {
    const asks = await Promise.all(["one", "two", "three"].map((n) => askForGuardianAction(n, `${n}@example.com`)));
    expect(asks.filter((r) => r.ok)).toHaveLength(2);
    expect(asks.find((r) => !r.ok)).toEqual({ ok: false, errors: [TWO], refusal: true });
    for (let i = 3; i <= 5; i++) {
      await db.update(guardianRequest).set({ state: "taken_back", answeredAt: new Date() }).where(eq(guardianRequest.state, "waiting"));
      expect(await askForGuardianAction(`n${i}`, `n${i}@example.com`)).toEqual(SENT);
    }
    await db.update(guardianRequest).set({ state: "taken_back", answeredAt: new Date() }).where(eq(guardianRequest.state, "waiting"));
    for (let i = 0; i < 2; i++) expect(await askForGuardianAction("six", "six@example.com")).toEqual({ ok: false, errors: ["You've asked five times today. Try again tomorrow."], refusal: true });
    expect(await db.select().from(guardianRequest)).toHaveLength(5);
    expect(await audits("parent.guardian.ask_refused")).toHaveLength(1); // once for the full window, not once a press
  });

  it("stores nothing for a person blocked, removed from the family or signed out since the page was read", async () => {
    const op = { familyId: a.identity.familyId, parentId: a.identity.parentId, sessionId: a.identity.sessionId, actor: { door: "parent" as const, id: a.identity.parentId, label: "a" }, ip: null };
    const ask = () => askForGuardian(op, { name: "Sam", email: "sam@example.com" });
    await db.update(parent).set({ blocked: true }).where(eq(parent.id, a.identity.parentId));
    expect(await ask()).toEqual({ ok: false, reason: "gone" });
    await db.update(parent).set({ blocked: false }).where(eq(parent.id, a.identity.parentId));
    expect(await askForGuardian({ ...op, familyId: b.identity.familyId }, { name: "Sam", email: "sam@example.com" })).toEqual({ ok: false, reason: "gone" });
    await db.delete(parentAuthSession).where(eq(parentAuthSession.id, a.identity.sessionId));
    expect(await ask()).toEqual({ ok: false, reason: "gone" });
    expect(await db.select().from(guardianRequest)).toEqual([]);
  });

});

describe("a parent's own requests", () => {
  it("as family A with B's request ids in every field: nothing of B comes back, and nothing of B changes", async () => {
    asParent(a.identity);
    const before = await db.select().from(guardianRequest).where(eq(guardianRequest.familyId, b.identity.familyId)).orderBy(asc(guardianRequest.id));
    const unknown = await takeBackRequestAction("00000000-0000-4000-8000-000000000000");
    expect(unknown).toEqual({ ok: false, errors: ["That request isn't here any more. Reload the page."], refusal: true });
    for (const id of [b.requests!.waitingId, b.requests!.declinedId, String(b.identity.familyId), "not-an-id", undefined, { id: b.requests!.waitingId }]) {
      expect(await takeBackRequestAction(id as never)).toEqual(unknown);
    }
    const said = JSON.stringify([await askForGuardianAction(b.requests!.waitingId, "x@example.com"), await askForGuardianAction("X", b.requests!.waitingId)]);
    for (const marker of b.markers) expect(said).not.toContain(marker);
    expect(await db.select().from(guardianRequest).where(eq(guardianRequest.familyId, b.identity.familyId)).orderBy(asc(guardianRequest.id))).toEqual(before);
    expect(await audits("parent.guardian.taken_back")).toEqual([]);
  });

  it("aren't shown to the family's other guardian, who can't take one back, nor under another family of the same person", async () => {
    const other = await seedParentIn({ familyQboId: FAMILY_A.family.qboId, name: "Other Guardian", email: "other@example.com" });
    asParent(other.identity);
    const page = await renderPage(FamilyPage);
    expect(page).toContain("Add another guardian");
    for (const marker of a.requests!.markers) expect(page).not.toContain(marker);
    expect(await takeBackRequestAction(a.requests!.waitingId)).toMatchObject({ ok: false });
    expect((await row(a.requests!.waitingId)).state).toBe("waiting");
    expect(await myGuardianRequests({ familyId: b.identity.familyId, parentId: a.identity.parentId })).toEqual([]);
  });

  it("take back a waiting one, once, audited; an answered one can't be", async () => {
    asParent(a.identity);
    expect(await takeBackRequestAction(a.requests!.waitingId)).toEqual({ ok: true, message: "Your request is taken back." });
    expect(await row(a.requests!.waitingId)).toMatchObject({ state: "taken_back", answeredBy: null });
    expect(await audits("parent.guardian.taken_back")).toMatchObject([{ actorId: a.identity.parentId, targetId: String(a.identity.familyId), after: { requestId: a.requests!.waitingId } }]);
    expect(await takeBackRequestAction(a.requests!.waitingId)).toMatchObject({ ok: false });
    expect(await takeBackRequestAction(a.requests!.declinedId)).toEqual({ ok: false, errors: ["The club has answered this request already."], refusal: true });
    expect(await renderPage(FamilyPage)).not.toContain("Ottoline");
    expect(mail.outbox).toEqual([]);
  });

  it("an answered one is shown for 30 days, with the club's address to write to and never the note or the email", async () => {
    asParent(a.identity);
    const page = await renderPage(FamilyPage);
    expect(text(page)).toContain("The club didn't add Cosmo Ravensworth. Questions? Write to the club.");
    expect(page).not.toContain(a.requests!.staffOnly[0]!);
    expect(page).not.toContain("cosmo.ravensworth@");
    const at = (ms: number) => db.update(guardianRequest).set({ answeredAt: new Date(Date.now() - ms) }).where(eq(guardianRequest.id, a.requests!.declinedId));
    await at(30 * DAY - 60_000);
    expect(await renderPage(FamilyPage)).toContain("Cosmo Ravensworth");
    await at(30 * DAY + 60_000);
    expect(await renderPage(FamilyPage)).not.toContain("Cosmo Ravensworth");
  });
});

describe("staff answer", () => {
  let staff: Awaited<ReturnType<typeof seedStaff>>;
  beforeEach(async () => { staff = await staffWith("reg@club.org", [R]); asStaff(staff); });
  const op = () => ({ actor: { door: "staff" as const, id: staff.id, label: staff.email }, ip: null, permission: R as typeof R });
  const waiting = () => a.requests!.waitingId;
  const EMAIL = "ottoline.fairweather@asked-by-a.example";
  const askerRow = () => and(eq(guardian.parentId, a.identity.parentId), eq(guardian.familyId, a.identity.familyId));

  it("only with the permission to change families: the pages and both actions refuse anyone else", async () => {
    asStaff(await staffWith("viewer@club.org", ["Roster.Read", "Parents.ReadWrite"]));
    expect(await pageOutcome(RequestsPage)).toEqual({ redirect: "/refused" });
    expect(await pageOutcome(RequestPage, { params: { id: waiting() } })).toEqual({ redirect: "/refused" });
    await expect(addRequestedGuardianAction(waiting(), null, false)).rejects.toThrow(AccessDenied);
    await expect(declineRequestAction(waiting(), "")).rejects.toThrow(AccessDenied);
    expect((await row(waiting())).state).toBe("waiting");
  });

  it("the list shows every waiting request, the oldest first, and no answered one", async () => {
    await seedGuardianRequest({ familyId: a.identity.familyId, askedBy: a.identity.parentId, name: "Oldest Ask", email: "oldest@example.com", createdAt: new Date(Date.now() - DAY) });
    const before = await allAudits();
    expect((await listRequests()).map((r) => r.name)).toEqual(["Oldest Ask", "Ottoline Fairweather", "Percival Nightingale"]);
    const page = text(await renderPage(RequestsPage));
    expect(page).toContain("3 requests, oldest first");
    expect(page).toContain(`Ottoline Fairweather, for ${FAMILY_A.family.name}`);
    expect(page).not.toContain("Cosmo Ravensworth");
    expect(page).not.toContain(EMAIL);
    expect(await allAudits()).toBe(before);
    await noRequests();
    expect(text(await renderPage(RequestsPage))).toContain("No requests waiting");
  });

  it("one request's page is audited, naming the family, and says what the portal knows of the address", async () => {
    const page = await requestPage(waiting());
    for (const said of [`Add Ottoline Fairweather to ${FAMILY_A.family.name}?`, `${FAMILY_A.parent.name} asked on`, EMAIL, "Nobody in the portal has this address.", FAMILY_A.parent.email,
      `${FAMILY_A.parent.name} will get an email saying the club didn't add Ottoline Fairweather.`]) expect(page).toContain(said);
    expect(page).not.toContain(`Open ${FAMILY_A.family.name}`); // the family's page is behind Roster.Read
    expect(await audits("roster.guardian_request.read")).toMatchObject([{ actorId: staff.id, permission: R, targetType: "family", targetId: String(a.identity.familyId), after: { requestId: waiting() } }]);
    for (const id of ["not-an-id", "00000000-0000-4000-8000-000000000000", String(a.identity.familyId)]) expect(await pageOutcome(RequestPage, { params: { id } }), id).toEqual({ notFound: true });
    expect(await audits("roster.guardian_request.read")).toHaveLength(1);
  });

  it("adds someone new: a guardian by addGuardian()'s own rules, the ask marked, the parent told once", async () => {
    expect(await addRequestedGuardianAction(waiting(), null, false)).toEqual({ ok: true, message: `Added Ottoline Fairweather. ${FAMILY_A.parent.name} was emailed.` });
    expect(await guardiansOf(a.identity)).toEqual([a.spec.parent.email, EMAIL].sort());
    expect(await row(waiting())).toMatchObject({ state: "added", answeredBy: staff.id, note: null });
    expect(await audits("roster.guardian_request.added")).toMatchObject([{ actorId: staff.id, permission: R, targetId: String(a.identity.familyId), after: { requestId: waiting(), email: EMAIL } }]);
    expect((await audits("parent.access.granted")).filter((r) => r.actorId === staff.id)).toHaveLength(1);
    expect(mail.outbox).toHaveLength(1);
    expect(mail.outbox[0]).toMatchObject({ to: a.spec.parent.email, subject: "Your request was answered" });
    expect(mail.outbox[0]!.text).toContain("The club added Ottoline Fairweather.");
    expect(await requestPage(waiting())).toContain("Added by reg on");
    expect(await addRequestedGuardianAction(waiting(), null, false)).toEqual({ ok: false, errors: ["This request has been answered or taken back already, so nothing was changed."], settled: true });
    expect(await declineRequestAction(waiting(), "")).toMatchObject({ ok: false });
    expect(mail.outbox).toHaveLength(1);
  });

  it("adds someone the portal knows only when the page showed them; anyone else changes nothing", async () => {
    const id = await seedGuardianRequest({ familyId: a.identity.familyId, askedBy: a.identity.parentId, name: "Betty", email: b.spec.parent.email });
    const page = await requestPage(id);
    expect(page).toContain(`In the portal as ${b.spec.parent.name}, a guardian of ${FAMILY_B.family.name}.`);
    expect(page).toContain(`Add ${b.spec.parent.name} to this family too`);
    const unseen = await addRequestedGuardianAction(id, null, false);
    expect(unseen).toMatchObject({ ok: false });
    expect(JSON.stringify(unseen)).toContain(`This address now belongs to ${b.spec.parent.name}`);
    // The person shown has another address by now: addGuardian() would have made someone new of the old one.
    expect(await addRequestedGuardianAction(id, a.identity.parentId, false)).toMatchObject({ ok: false, errors: [expect.stringContaining("doesn't have this address any more")] });
    expect((await row(id)).state).toBe("waiting");
    expect(await guardiansOf(a.identity)).toEqual([a.spec.parent.email]);
    expect(await addRequestedGuardianAction(id, b.identity.parentId, false)).toMatchObject({ ok: true });
    expect(await guardiansOf(a.identity)).toEqual([a.spec.parent.email, b.spec.parent.email].sort());
    // The parent is told the name they typed, never the one the portal knew.
    expect(mail.outbox.map((m) => [m.to, m.text.includes("The club added Betty."), m.text.includes(b.spec.parent.name)])).toEqual([[a.spec.parent.email, true, false]]);
  });

  it("with no books on, a busy answer names none", async () => {
    await accountingOff();
    add.instead = async () => ({ ok: false, reason: "busy" });
    try {
      expect(await addRequestedGuardianAction(waiting(), null, false)).toEqual({ ok: false, errors: ["The families are being changed by someone else just now, so nothing was changed. Try again in a minute."] });
    } finally { add.instead = null; }
    expect((await addRefused()).being_changed).toBe("This guardian is being changed by someone else just now, so nothing was changed. Try again in a minute.");
  });

  it("every refusal of addGuardian() leaves the ask waiting, says why and emails nobody", async () => {
    const refused = await addRefused();
    for (const reason of Object.keys(refused).filter((r) => r !== "already") as (keyof typeof refused)[]) {
      add.instead = async () => ({ ok: false, reason });
      expect(await addRequestedGuardianAction(waiting(), null, false), reason).toEqual({ ok: false, errors: [refused[reason]] });
      expect(await row(waiting()), reason).toMatchObject({ state: "waiting", answeredBy: null, answeredAt: null });
    }
    add.instead = null;
    // And the real ones a request meets: a blocked holder, an inactive family, a roster read under way.
    const blocked = await seedParent({ name: "Blocked Person", email: EMAIL, blocked: true });
    expect(await requestPage(waiting())).not.toContain("Mark as added");
    expect(await addRequestedGuardianAction(waiting(), blocked.id, false)).toEqual({ ok: false, errors: [BLOCKED_WORDS] });
    await db.update(parent).set({ blocked: false }).where(eq(parent.id, blocked.id));
    await db.update(family).set({ active: false }).where(eq(family.id, a.identity.familyId));
    expect(await addRequestedGuardianAction(waiting(), blocked.id, false)).toEqual({ ok: false, errors: [INACTIVE_WORDS] });
    await db.update(family).set({ active: true }).where(eq(family.id, a.identity.familyId));
    const lock = await holdTheRosterLock();
    try { expect(await addFromRequest(waiting(), blocked.id, false, staff.id, op(), { rosterWaitMs: 50 })).toEqual({ ok: false, reason: "busy" }); } finally { await lock.release(); }
    expect((await row(waiting())).state).toBe("waiting");
    expect(await guardiansOf(a.identity)).toEqual([a.spec.parent.email]);
    expect(await audits("roster.guardian_request.added")).toEqual([]);
    expect(mail.outbox).toEqual([]);
  });

  it("two staff pressing at once add one guardian, answer once and email once", async () => {
    const both = await Promise.all([addRequestedGuardianAction(waiting(), null, false), addRequestedGuardianAction(waiting(), null, false), declineRequestAction(waiting(), "")]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(await audits("roster.guardian_request.added").then((r) => r.length) + (await audits("roster.guardian_request.declined")).length).toBe(1);
    expect((await guardiansOf(a.identity)).filter((e) => e === EMAIL).length).toBe((await row(waiting())).state === "added" ? 1 : 0);
    expect(mail.outbox).toHaveLength(1);
  });

  it("while an add is under way, a take-back and a decline are told so at once, and change nothing", async () => {
    let go!: () => void, started!: () => void;
    const under = new Promise<void>((r) => { started = r; }), gate = new Promise<void>((r) => { go = r; });
    add.instead = async () => { started(); await gate; return { ok: false, reason: "busy" }; };
    const adding = addRequestedGuardianAction(waiting(), null, false);
    await under;
    expect(await declineRequestAction(waiting(), "")).toEqual({ ok: false, errors: ["Someone else is answering this request at this moment. Reload the page to see how it stands."] });
    asParent(a.identity);
    expect(await takeBackRequestAction(waiting())).toEqual({ ok: false, errors: ["The club is answering this request right now. Reload the page in a minute."], refusal: true });
    go();
    expect(await adding).toMatchObject({ ok: false });
    expect(await takeBackRequestAction(waiting())).toMatchObject({ ok: true });
  });

  it("a portal stopped after the add and before the mark: the ask still waits, and the next press marks it with no second guardian", async () => {
    // What a stop leaves: addGuardian() committed, the ask as it was.
    const added = await addGuardian(a.identity.familyId, { name: "Ottoline Fairweather", email: EMAIL, samePerson: null }, op());
    if (!added.ok) throw new Error("not added");
    expect(await requestPage(waiting())).toContain("Mark as added");
    // Pressed from the page as it was before the stop, which showed nobody with the address.
    expect(await addRequestedGuardianAction(waiting(), null, false)).toMatchObject({ ok: true });
    expect((await row(waiting())).state).toBe("added");
    expect(await guardiansOf(a.identity)).toEqual([a.spec.parent.email, EMAIL].sort());
    expect((await audits("roster.guardian_request.added"))[0]!.after).toMatchObject({ alreadyGuardian: true });
    expect(mail.outbox).toHaveLength(1);
  });

  it("someone the club removed from this family is never let back in unseen: the page says so, and only a press from it gives it back", async () => {
    const id = await seedGuardianRequest({ familyId: a.identity.familyId, askedBy: a.identity.parentId, name: "Sam", email: "sam@example.com" });
    const sam = await seedParentIn({ familyQboId: FAMILY_A.family.qboId, name: "Sam Removed", email: "sam@example.com" });
    const samId = sam.identity.parentId;
    expect(await requestPage(id)).toContain("Mark as added");
    await db.update(guardian).set({ status: "disabled", disabledReason: "removed", statusBeforeDisable: "active" }).where(and(eq(guardian.parentId, samId), eq(guardian.familyId, a.identity.familyId)));
    // Mark as added, pressed from the page as it was before they were removed.
    expect(await addRequestedGuardianAction(id, samId, false)).toMatchObject({ ok: false, errors: [expect.stringContaining("was a guardian of this family before")] });
    expect((await row(id)).state).toBe("waiting");
    expect(await guardiansOf(a.identity)).toEqual([a.spec.parent.email]);
    const page = await requestPage(id);
    expect(page).toContain("The club ended Sam Removed's place in this family before. Adding them gives it back");
    expect(page).toContain("Add Sam Removed back to this family");
    expect(await addRequestedGuardianAction(id, samId, true)).toMatchObject({ ok: true, message: expect.stringContaining("Sam Removed's sign-in for this family is back.") });
    expect(await guardiansOf(a.identity)).toEqual([a.spec.parent.email, "sam@example.com"].sort());
  });

  it("many requests added at once all go through: they never hold every database connection between them", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) ids.push(await seedGuardianRequest({ familyId: a.identity.familyId, askedBy: a.identity.parentId, name: `Many ${i}`, email: `many${i}@example.com` }));
    const all = await Promise.all(ids.map((id) => addRequestedGuardianAction(id, null, false)));
    expect(all.filter((r) => !r.ok)).toEqual([]);
    expect(await guardiansOf(a.identity)).toHaveLength(13);
  }, 60_000);

  it("the page says who will be emailed, and offers no add to an inactive family", async () => {
    await seedParentSettings({ welcome: true });
    const EMAILED = "and will get an email to set up their sign-in.";
    expect(await requestPage(waiting())).toContain(EMAILED);
    await seedParentSettings({ signin: false });
    expect(await requestPage(waiting())).toContain("They'll get an email to set up their sign-in once parent sign-ins are on.");
    await seedParentSettings({ signin: true, welcome: false });
    expect(await requestPage(waiting())).toContain("Welcome emails are off, so they won't get an email.");
    await seedParentSettings({ welcome: true });
    const known = await seedParent({ name: "Known Person", email: EMAIL });
    expect(await requestPage(waiting())).toContain(EMAILED);
    await db.update(parent).set({ welcomedAt: new Date() }).where(eq(parent.id, known.id));
    expect(await requestPage(waiting())).not.toContain(EMAILED);
    await db.update(family).set({ active: false }).where(eq(family.id, a.identity.familyId));
    const page = await requestPage(waiting());
    expect(page).toContain(INACTIVE_WORDS);
    expect(page).not.toContain("Add Known Person");
  });

  it("a family whose sign-ins are held: the page says so before the press, and the answer after it", async () => {
    const HELD = "This family's sign-ins are held, so";
    expect(await requestPage(waiting())).not.toContain(HELD);
    await db.update(family).set({ signinHeldAt: new Date(), signinHeldBy: staff.id }).where(eq(family.id, a.identity.familyId));
    expect(await requestPage(waiting())).toContain(`${HELD} Ottoline Fairweather can't sign in until`);
    expect(await addRequestedGuardianAction(waiting(), null, false)).toMatchObject({ ok: true, status: "attention", message: expect.stringContaining(HELD) });
  });

  it("a blocked holder's page is linked only for staff who may unblock them", async () => {
    const p = await seedParent({ name: "Blocked Person", email: EMAIL, blocked: true });
    const page = () => renderPage(RequestPage, { params: { id: waiting() } });
    expect(await page()).not.toContain(`/staff/parents/${p.id}`);
    asStaff(await staffWith("both@club.org", [R, "Parents.ReadWrite"]));
    expect(await page()).toContain(`href="/staff/parents/${p.id}"`);
  });

  it("declines with a note only staff see; the parent is told, never why", async () => {
    expect(await declineRequestAction(waiting(), "n".repeat(501))).toEqual({ ok: false, errors: ["Keep the note to 500 characters."] });
    expect((await row(waiting())).state).toBe("waiting");
    expect(await declineRequestAction(waiting(), "  Zanzibar court order  ")).toEqual({ ok: true, message: `Declined. ${FAMILY_A.parent.name} was emailed.` });
    expect(await row(waiting())).toMatchObject({ state: "declined", note: "Zanzibar court order", answeredBy: staff.id });
    expect(await audits("roster.guardian_request.declined")).toMatchObject([{ after: { requestId: waiting(), note: "Zanzibar court order" } }]);
    expect(mail.outbox).toHaveLength(1);
    expect(mail.outbox[0]!.text).toContain("The club didn't add Ottoline Fairweather. Questions? Write to the club.");
    expect(mail.outbox[0]!.text + mail.outbox[0]!.html).not.toContain("Zanzibar");
    expect(await requestPage(waiting())).toContain("Zanzibar court order");
    asParent(a.identity);
    const page = await renderPage(FamilyPage);
    expect(text(page)).toContain("The club didn't add Ottoline Fairweather.");
    expect(page).not.toContain("Zanzibar");
    expect(await guardiansOf(a.identity)).toEqual([a.spec.parent.email]);
  });

  it("an email that can't be sent is said to staff, and the answer stands", async () => {
    mail.down = true;
    expect(await declineRequestAction(waiting(), "")).toEqual({ ok: true, status: "attention",
      message: `Declined. The email to ${FAMILY_A.parent.name} couldn't be sent. Check outgoing mail under Settings, Outgoing mail.` });
    expect((await row(waiting())).state).toBe("declined");
  });

  it("asker blocked or no longer a guardian: it can only be declined, and nobody is emailed", async () => {
    const [was] = await db.select().from(guardian).where(askerRow());
    for (const gone of ["blocked", "removed"] as const) {
      await db.update(parent).set({ blocked: gone === "blocked" }).where(eq(parent.id, a.identity.parentId));
      if (gone === "removed") await db.update(guardian).set({ status: "disabled", disabledReason: "removed", statusBeforeDisable: was!.status as "active" }).where(askerRow());
      expect(await requestPage(waiting()), gone).toContain("so this request can only be declined");
      expect(await addRequestedGuardianAction(waiting(), null, false), gone).toEqual({ ok: false, errors: ["The person who asked is blocked or no longer a guardian of this family, so this request can only be declined."] });
    }
    expect(await declineRequestAction(waiting(), "")).toEqual({ ok: true, message: `Declined. ${FAMILY_A.parent.name} wasn't emailed.` });
    expect(mail.outbox).toEqual([]);
  });

  it("with parent sign-ins off, nobody is emailed a link to a page they can't open", async () => {
    await seedParentSettings({ signin: false });
    expect(await requestPage(waiting())).toContain("so they won't get an email");
    expect(await addRequestedGuardianAction(waiting(), null, false)).toMatchObject({ ok: true, message: expect.stringContaining("wasn't emailed") });
    expect(mail.outbox).toEqual([]);
  });

  it("values no page sends get one plain refusal", async () => {
    for (const [id, who] of [["x", null], [waiting(), "x"], [waiting(), 7], [null, null], [{}, null]] as [unknown, unknown][]) {
      expect(await addRequestedGuardianAction(id as never, who as never, false)).toEqual({ ok: false, errors: [NOT_FROM_PAGE] });
    }
    for (const [id, note] of [["x", ""], [waiting(), null], [waiting(), "n".repeat(2001)]] as [unknown, unknown][]) {
      expect(await declineRequestAction(id as never, note as never)).toEqual({ ok: false, errors: [NOT_FROM_PAGE] });
    }
    expect((await row(waiting())).state).toBe("waiting");
  });
});
