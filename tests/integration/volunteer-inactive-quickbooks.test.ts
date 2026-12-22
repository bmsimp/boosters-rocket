import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";

// Every request goes to the QuickBooks stub, never Intuit.
const stubBase = vi.hoisted(() => ({ url: "" }));
vi.mock("@/plugins/quickbooks/connection/endpoints", async (original) => {
  const m = await original<typeof import("@/plugins/quickbooks/connection/endpoints")>();
  return { ...m, qboEndpoints: () => ({ authorize: `${stubBase.url}/authorize`, token: `${stubBase.url}/token`, revoke: `${stubBase.url}/revoke`,
    api: { sandbox: stubBase.url, production: stubBase.url } }) };
});
const mail = vi.hoisted(() => ({ to: [] as string[] }));
vi.mock("@/lib/mail/senders", () => ({ SMTP_PASSWORD_AAD: "mail:smtp-password", buildSender: async () => async (m: { to: string }) => { mail.to.push(m.to); } }));

import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { family, student, volunteerSignup, writeQueue } from "@/lib/db/schema";
import { refreshRoster } from "@/plugins/quickbooks/books/refresh";
import { loadAccountingLinks } from "@/plugins/quickbooks/links/mapping";
import { runWriteQueue } from "@/plugins/quickbooks/writes/queue";
import { askFamilyInactive, changeInPortal, coverStamp, deactivateLinked, familyCover, takeFromBooks } from "@/plugins/quickbooks/writes/writes";
import { freeInactivePlaces } from "@/lib/volunteer/inactive";
import { recordOfCustomer } from "../helpers/app-records";
import { resetDb, seedWorkingMail } from "../helpers/db";
import { startQboStub, type QboStub } from "../helpers/qbo-stub";
import { seedParentSettings, SIGNINS_ON } from "../helpers/roster-cache";
import { asOp, connectRoster, seedAnaRivera, staffWith, WORKER } from "../helpers/roster-writes";
import { seedEvent, seedSignup } from "../helpers/volunteer";

/**
 * Every way a record goes inactive with QuickBooks on frees its volunteer places (issue #332), by the one worker step
 * (src/lib/volunteer/inactive.ts). The company is fznCompany()'s: Rivera Family 10 with Ana Rivera 11 (Parent) and Leo
 * Rivera 12 (Student).
 */
vi.setConfig({ testTimeout: 60_000 });
let stub: QboStub;
beforeAll(async () => { stub = await startQboStub(); stubBase.url = stub.base; });
afterAll(() => stub.close());

let tag: string, op: ReturnType<typeof asOp>, ana: { id: string; email: string };
let ofLeo: string, ofAna: string;
beforeEach(async () => {
  await resetDb(); stub.reset(); mail.to = [];
  stub.quirks.balances = true;
  await seedParentSettings(SIGNINS_ON);
  await seedWorkingMail();
  op = asOp(await staffWith("registrar@club.org", ["Roster.Read", "Roster.Family.ReadWrite", "Accounting.Link.ReadWrite"]));
  tag = await connectRoster(stub);
  ({ ana } = await seedAnaRivera());
  const { shifts: [shift] } = await seedEvent({ name: "Fall Festival", shifts: [{ places: 2 }] });
  ofLeo = (await seedSignup({ shiftId: shift!.id, familyQboId: "10", signedUpBy: ana.id, student: { qboId: "12", name: "Leo Rivera" } })).id;
  ofAna = (await seedSignup({ shiftId: shift!.id, familyQboId: "10", signedUpBy: ana.id, guardianName: "Ana Rivera" })).id;
});
const live = async () => (await db.select().from(volunteerSignup).where(isNull(volunteerSignup.cancelledAt))).map((s) => s.id).sort();
const inactivate = async () => {
  const c = (await familyCover("10"))!, id = String(await recordOfCustomer("10", "family"));
  return askFamilyInactive(id, coverStamp(id, [c.family.qboId, ...c.under.map((u) => u.qboId)]), tag, op);
};

describe("a record made inactive with QuickBooks on frees its places", () => {
  it("an unlinked student, and then an unlinked family with a guardian's own", async () => {
    const [oak] = await db.insert(family).values({ name: "Oak Family", active: true }).returning();
    const [amy] = await db.insert(student).values({ name: "Amy Oak", active: true, familyId: oak!.id }).returning();
    const { shifts: [shift] } = await seedEvent({ shifts: [{ places: 2 }] });
    const place = { shiftId: shift!.id, familyId: oak!.id, signedUpBy: ana.id };
    await db.insert(volunteerSignup).values([{ ...place, fillerKind: "student", studentId: amy!.id, fillerName: "Amy Oak" }, { ...place, fillerKind: "guardian", fillerParentId: ana.id, fillerName: "Ana Rivera" }]);
    const names = async () => (await db.select().from(volunteerSignup).where(and(eq(volunteerSignup.familyId, oak!.id), isNull(volunteerSignup.cancelledAt)))).map((s) => s.fillerName);
    expect(await changeInPortal({ op: "deactivate_student", studentId: String(amy!.id) }, tag, op)).toMatchObject({ ok: true });
    expect(await freeInactivePlaces()).toMatchObject({ freed: 1 });
    expect(await names()).toEqual(["Ana Rivera"]);
    expect(await changeInPortal({ op: "deactivate_family", familyId: String(oak!.id) }, tag, op)).toMatchObject({ ok: true });
    expect(await freeInactivePlaces()).toMatchObject({ freed: 1 });
    expect(await names()).toEqual([]);
    expect(await live()).toEqual([ofLeo, ofAna].sort());
    expect(mail.to).toEqual([]); // Ana is no guardian of this family
  });

  it("a linked student", async () => {
    expect(await deactivateLinked({ kind: "student", recordId: String(await recordOfCustomer("12", "student")) }, tag, op)).toMatchObject({ ok: true });
    expect(await freeInactivePlaces()).toEqual({ freed: 1, sent: 1, failed: 0 });
    expect(await live()).toEqual([ofAna]);
    expect(mail.to).toEqual([ana.email]);
  });

  it("a whole linked family", async () => {
    expect((await inactivate()).result).toMatchObject({ ok: true });
    expect(await freeInactivePlaces()).toEqual({ freed: 2, sent: 2, failed: 0 });
    expect(await live()).toEqual([]);
  });

  it("one the queue finishes later: kept until then, freed after", async () => {
    // QuickBooks makes Leo inactive, and the answer never comes back.
    stub.onApiRequest = (c) => { stub.loseUpdateAnswer = c.method === "POST" && /"Id":"12"/.test(c.body); };
    expect((await inactivate()).result).toMatchObject({ ok: false });
    stub.onApiRequest = null; stub.loseUpdateAnswer = false;
    expect(await freeInactivePlaces()).toMatchObject({ freed: 0 });
    await db.update(writeQueue).set({ nextTryAt: new Date(Date.now() - 60_000) });
    await runWriteQueue();
    expect(await freeInactivePlaces()).toMatchObject({ freed: 1 });
    expect(await live()).toEqual([ofAna]);
  });

  it("one taken as inactive on Accounting links, whose words say so first", async () => {
    stub.customers = stub.customers.map((c) => (c.Id === "12" ? { ...c, Active: false } : c));
    expect(await refreshRoster(WORKER)).toMatchObject({ ok: true });
    expect(await freeInactivePlaces()).toMatchObject({ freed: 0 }); // the books alone change nothing here
    const offer = (await loadAccountingLinks()).rows.flatMap((r) => r.takes).find((t) => t.field === "inactive" && t.kind === "student")!;
    expect(offer.words.join(" ")).toContain("Their places on volunteer shifts that haven't started are freed.");
    expect(await takeFromBooks({ field: "inactive", kind: "student", recordId: offer.recordId, stamp: offer.stamp }, tag, op)).toMatchObject({ ok: true });
    expect(await freeInactivePlaces()).toMatchObject({ freed: 1 });
    expect(await live()).toEqual([ofAna]);
    // Then the whole family.
    stub.customers = stub.customers.map((c) => (c.Id === "10" ? { ...c, Active: false } : c));
    expect(await refreshRoster(WORKER)).toMatchObject({ ok: true });
    const whole = (await loadAccountingLinks()).rows.flatMap((r) => r.takes).find((t) => t.field === "inactive" && t.kind === "family")!;
    expect(whole.words.join(" ")).toContain("Its places on shifts that haven't started are freed.");
    expect(await takeFromBooks({ field: "inactive", kind: "family", recordId: whole.recordId, stamp: whole.stamp }, tag, op)).toMatchObject({ ok: true });
    expect(await freeInactivePlaces()).toMatchObject({ freed: 1 });
    expect(await live()).toEqual([]);
  });
});
