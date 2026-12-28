// What a change of company would end and keep, counted for the switch page (stage 4's slice M8): staff-only, since it
// counts every family's links, records, requests and buy-outs (STAFF_ONLY_IMPORTS in tests/integration/page-guards.test.ts).
// Counts only: nothing names a family, a person or a company. Not audited, as a list of many families is not.
import "server-only";
import { and, count, eq, inArray, isNotNull, notExists, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { accountingLink, buyout, family, guardian, student, qboBill, writeQueue, type QboEnvironment, type QboMode } from "@/lib/db/schema";
import { LIVE_STATES } from "@/plugins/quickbooks/buyouts/rules";
import { halfDoneBills } from "@/plugins/quickbooks/bills/company-change";
import { getRosterSource } from "@/plugins/quickbooks/books/source";
import { connectionView } from "../connection/connection";

export type SwitchPreview = {
  /** Whether the roster names a company: with none there is nothing to switch from, and a first connect needs no switch. */
  rosterNamesCompany: boolean;
  /** Whether QuickBooks is connected now: a switch starts with Disconnect. */
  connected: boolean;
  /**
   * How the next connect goes, and to which QuickBooks (connectionView()): through Boosters Rocket the switch page asks
   * (the saved choice first, the owner's finding of 2026-11-25); with the club's own Intuit app it is what the keys are for.
   */
  connectMode: QboMode; environment: QboEnvironment | null;
  /** Ended by a switch: every link to the books, by kind. */
  links: { families: number; students: number; guardians: number };
  /** Requests still to be sent to the roster's company (waiting, stuck or kept refused), given up by a switch. */
  waitingRequests: number;
  /** Unpaid live volunteer buy-outs, ended by a switch and listed for the treasurer. */
  unpaidBuyouts: number;
  /** Paid buy-outs, which keep counting. */
  paidBuyouts: number;
  /** Bills the portal made, ended by a switch with their invoices left in the earlier company's books. */
  madeBills: number;
  /** Bills still being made or stuck: a switch waits for them. */
  halfDoneBills: number;
  /** Kept: the app's own records. */
  kept: { families: number; students: number; guardians: number };
};

const UNPAID_LIVE = LIVE_STATES.filter((s) => s !== "paid");
const n = (rows: { n: number }[]) => Number(rows[0]?.n ?? 0);

/** What a change of company would end and keep, as it stands now (open question 16 of the app-owned families spec). */
export async function switchPreview(): Promise<SwitchPreview> {
  const [source, conn, links, queued, unpaid, paid, madeBills, halfDone, families, students, guardians] = await Promise.all([
    getRosterSource(), connectionView(),
    db.select({ families: sql<number>`count(${accountingLink.familyId})::int`, students: sql<number>`count(${accountingLink.studentId})::int`,
      guardians: sql<number>`count(${accountingLink.guardianId})::int` }).from(accountingLink),
    db.select({ n: count() }).from(writeQueue).where(inArray(writeQueue.state, ["waiting", "stuck", "refused"])),
    db.select({ n: count() }).from(buyout).where(inArray(buyout.state, [...UNPAID_LIVE])),
    db.select({ n: count() }).from(buyout).where(eq(buyout.state, "paid")),
    db.select({ n: count() }).from(qboBill).where(eq(qboBill.state, "made")), halfDoneBills(),
    db.select({ n: count() }).from(family), db.select({ n: count() }).from(student), db.select({ n: count() }).from(guardian),
  ]);
  const l = links[0];
  return {
    rosterNamesCompany: source !== null, connected: conn.connected, connectMode: conn.connectMode, environment: conn.environment,
    links: { families: Number(l?.families ?? 0), students: Number(l?.students ?? 0), guardians: Number(l?.guardians ?? 0) },
    waitingRequests: n(queued), unpaidBuyouts: n(unpaid), paidBuyouts: n(paid), madeBills: n(madeBills), halfDoneBills: halfDone,
    kept: { families: n(families), students: n(students), guardians: n(guardians) },
  };
}

/**
 * How many active families have no link to a customer of the roster's company: after a switch, every one, until staff
 * link them again on Accounting links. Zero while the roster names no company.
 */
export async function familiesToLinkAgain(): Promise<number> {
  const source = await getRosterSource();
  if (source === null) return 0;
  return n(await db.select({ n: count() }).from(family).where(and(eq(family.active, true), notExists(
    db.select({ id: accountingLink.id }).from(accountingLink).where(and(eq(accountingLink.familyId, family.id), eq(accountingLink.realmId, source), isNotNull(accountingLink.familyId)))))));
}
