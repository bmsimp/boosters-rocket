// Staff only: printed trip sheets (docs/superpowers/specs/2026-12-21-health-details-design.md, section 5). The portal
// keeps that a sheet was printed, for which trip and students, and when its copies were destroyed: never what it said.
import "server-only";
import { and, asc, count, eq, inArray, isNull, lt } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { clubEvent, clubEventGroup, clubGroup, clubGroupMember, family, healthSheet, staffUser, student } from "@/lib/db/schema";
import { writeAudit } from "@/lib/audit/log";
import { groupCounts } from "@/lib/calendar/audience";
import { listClubEvents } from "@/lib/calendar/staff";
import { asAppStudentId } from "@/lib/families/ids";
import { isUuid } from "@/lib/seasons/ids";
import { clubToday } from "@/lib/settings/club";
import { isRealDay, NOT_FROM_PAGE } from "./rules";
import { lastDeleteDay } from "./setting";
import { readHealthOf, type ReaderOp, type ReadHealth } from "./staff";
import { healthUntil } from "./state";

export const TRIP_NAME_MAX = 120;
const SHEET_MAX = 1000;
type No = { ok: false; errors: string[] };
const refuse = (...errors: string[]): No => ({ ok: false, errors });

/** The calendar's events still to come, each with the students of its groups (none for an event for everyone). */
export type TripChoice = { id: string; title: string; on: string; studentIds: string[] };
export async function tripChoices(): Promise<TripChoice[]> {
  const events = await listClubEvents("upcoming");
  const rows = events.length === 0 ? [] : await db.selectDistinct({ eventId: clubEventGroup.eventId, studentId: clubGroupMember.studentId }).from(clubEventGroup)
    .innerJoin(clubEvent, eq(clubEvent.id, clubEventGroup.eventId))
    .innerJoin(clubGroup, and(eq(clubGroup.id, clubEventGroup.groupId), groupCounts()))
    .innerJoin(clubGroupMember, eq(clubGroupMember.groupId, clubGroup.id))
    .innerJoin(student, and(eq(student.id, clubGroupMember.studentId), eq(student.active, true)))
    .innerJoin(family, and(eq(family.id, student.familyId), eq(family.active, true)))
    .where(inArray(clubEventGroup.eventId, events.map((e) => e.id)));
  return events.map((e) => ({ id: e.id, title: e.title, on: e.startsOn, studentIds: rows.filter((r) => r.eventId === e.id).map((r) => String(r.studentId)) }));
}

/** Records the sheet, and answers its id: its page, which prints, is where the details are read. */
export async function makeSheet(raw: unknown, op: ReaderOp & { staffUserId: string }): Promise<{ ok: true; id: string } | No> {
  const r = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  if (!Array.isArray(r.studentIds) || r.studentIds.length > SHEET_MAX || !r.studentIds.every(isUuid)) return refuse(NOT_FROM_PAGE);
  const ids = [...new Set(r.studentIds as string[])], today = await clubToday();
  if ((await healthUntil()) === null) return refuse(NOT_FROM_PAGE);
  let trip: { tripName: string; tripOn: string; tripEndsOn: string };
  if (r.eventId !== null) {
    const e = isUuid(r.eventId) ? (await listClubEvents("upcoming", today)).find((x) => x.id === r.eventId) : undefined;
    if (!e) return refuse("That event isn't on the calendar any more. Reload the page and choose the trip again.");
    trip = { tripName: e.title, tripOn: e.startsOn, tripEndsOn: e.endsOn };
  } else {
    const name = typeof r.name === "string" ? r.name.trim() : "", day = typeof r.day === "string" ? r.day : "";
    const errors = [name === "" ? "Enter the trip's name." : name.length > TRIP_NAME_MAX ? `The trip's name can be ${TRIP_NAME_MAX} characters at most.` : null,
      !isRealDay(day) || day < today || day > lastDeleteDay(today) ? "Pick the day of the trip, within the next 12 months." : null].filter((x): x is string => x !== null);
    if (errors.length) return refuse(...errors);
    trip = { tripName: name, tripOn: day, tripEndsOn: day };
  }
  if (ids.length === 0) return refuse("Tick at least one student.");
  return db.transaction(async (tx) => {
    const here = await tx.select({ id: student.id }).from(student).innerJoin(family, and(eq(family.id, student.familyId), eq(family.active, true)))
      .where(and(inArray(student.id, ids.map(asAppStudentId)), eq(student.active, true)));
    if (here.length !== ids.length) return refuse("One of the students ticked isn't active any more. Reload the page and tick them again.");
    const [s] = await tx.insert(healthSheet).values({ ...trip, studentIds: ids, printedBy: op.staffUserId }).returning({ id: healthSheet.id });
    await writeAudit({ actor: op.actor, action: "health.sheet.print", targetType: "health_sheet", targetId: s!.id, after: { trip: trip.tripName, tripOn: trip.tripOn, studentIds: ids }, ip: op.ip }, tx);
    return { ok: true as const, id: s!.id };
  });
}

export type SheetView = { trip: string; on: string; endsOn: string; by: string; at: string; students: ReadHealth[] };
/** A sheet to print, until the trip is over or its copies are destroyed. */
export async function openSheet(id: unknown, op: ReaderOp): Promise<SheetView | null> {
  if (!isUuid(id)) return null;
  const [s] = await db.select({ sheet: healthSheet, name: staffUser.name, email: staffUser.email }).from(healthSheet).innerJoin(staffUser, eq(staffUser.id, healthSheet.printedBy)).where(eq(healthSheet.id, id));
  if (!s || s.sheet.destroyedAt || s.sheet.tripEndsOn < (await clubToday())) return null;
  return { trip: s.sheet.tripName, on: s.sheet.tripOn, endsOn: s.sheet.tripEndsOn, by: s.name || s.email, at: s.sheet.printedAt.toISOString(), students: await readHealthOf(s.sheet.studentIds, op, id) };
}

export type SheetRow = { id: string; trip: string; on: string; endsOn: string; printedAt: string; students: number; over: boolean };
/** The sheets not yet marked destroyed, the soonest trip first. */
export async function sheetsOut(): Promise<SheetRow[]> {
  const today = await clubToday();
  const rows = await db.select().from(healthSheet).where(isNull(healthSheet.destroyedAt)).orderBy(asc(healthSheet.tripOn), asc(healthSheet.printedAt));
  return rows.map((r) => ({ id: r.id, trip: r.tripName, on: r.tripOn, endsOn: r.tripEndsOn, printedAt: r.printedAt.toISOString(), students: r.studentIds.length, over: r.tripEndsOn < today }));
}

export async function sheetsToDestroy(): Promise<number> {
  const [r] = await db.select({ n: count() }).from(healthSheet).where(and(isNull(healthSheet.destroyedAt), lt(healthSheet.tripEndsOn, await clubToday())));
  return r!.n;
}

export async function markSheetDestroyed(id: unknown, op: ReaderOp & { staffUserId: string }): Promise<{ ok: true; message: string } | No> {
  if (!isUuid(id)) return refuse(NOT_FROM_PAGE);
  const today = await clubToday();
  return db.transaction(async (tx) => {
    const [s] = await tx.update(healthSheet).set({ destroyedAt: new Date(), destroyedBy: op.staffUserId })
      .where(and(eq(healthSheet.id, id), isNull(healthSheet.destroyedAt), lt(healthSheet.tripEndsOn, today))).returning({ trip: healthSheet.tripName });
    if (!s) return refuse(NOT_FROM_PAGE);
    await writeAudit({ actor: op.actor, action: "health.sheet.destroyed", targetType: "health_sheet", targetId: id, ip: op.ip }, tx);
    return { ok: true as const, message: `The sheet for ${s.trip} is marked destroyed.` };
  });
}
