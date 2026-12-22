// What stands in the way of removing a volunteer requirement (src/lib/seasons/setup.ts): places families hold on
// shifts that count toward it, credit counting toward it, and buy-outs chosen for it. Removing it would unlink every such shift at once, and
// nothing would say which; credit done outside the portal for it would go with it.
import "server-only";
import { and, asc, count, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { buyout, volunteerCredit, volunteerEvent, volunteerShift, volunteerShiftRequirement, volunteerSignup } from "@/lib/db/schema";

/** What counts toward some requirements, or did: `removed` is credit staff took away, whose row is kept as a record. */
export type VolunteerRecords = { places: number; credits: number; removedOutside: number; removedCheckIns: number; buyouts: number };

/**
 * What families hold toward these requirements: live places on shifts and events still on and not checked in yet;
 * credit, from a check-in on a shift linked to one of them (cancelled or not: credit earned stays) or done outside the
 * portal toward one of them; credit of either kind that staff removed; and buy-outs.
 */
export async function volunteerRecords(requirementIds: readonly string[], tx: Tx): Promise<VolunteerRecords> {
  if (requirementIds.length === 0) return { places: 0, credits: 0, removedOutside: 0, removedCheckIns: 0, buyouts: 0 };
  const ids = [...requirementIds];
  const byRemoved = { live: sql<number>`(count(*) filter (where ${volunteerCredit.removedAt} is null))::int`, removed: sql<number>`(count(*) filter (where ${volunteerCredit.removedAt} is not null))::int` };
  const [places] = await tx.select({ n: count() }).from(volunteerShiftRequirement)
    .innerJoin(volunteerShift, eq(volunteerShift.id, volunteerShiftRequirement.shiftId))
    .innerJoin(volunteerEvent, eq(volunteerEvent.id, volunteerShift.eventId))
    .innerJoin(volunteerSignup, eq(volunteerSignup.shiftId, volunteerShift.id))
    .leftJoin(volunteerCredit, and(eq(volunteerCredit.signupId, volunteerSignup.id), isNull(volunteerCredit.removedAt)))
    .where(and(inArray(volunteerShiftRequirement.requirementId, ids), isNull(volunteerShift.cancelledAt), isNull(volunteerEvent.cancelledAt), isNull(volunteerSignup.cancelledAt), isNull(volunteerCredit.id)));
  const [checkIns] = await tx.select(byRemoved).from(volunteerShiftRequirement)
    .innerJoin(volunteerSignup, eq(volunteerSignup.shiftId, volunteerShiftRequirement.shiftId))
    .innerJoin(volunteerCredit, eq(volunteerCredit.signupId, volunteerSignup.id))
    .where(inArray(volunteerShiftRequirement.requirementId, ids));
  const [outside] = await tx.select(byRemoved).from(volunteerCredit).where(inArray(volunteerCredit.requirementId, ids));
  // A buy-out of any state: it is a family's record of an invoice, and keeps the requirement it was for.
  const [bought] = await tx.select({ n: count() }).from(buyout).where(inArray(buyout.requirementId, ids));
  return { places: places?.n ?? 0, credits: (checkIns?.live ?? 0) + (outside?.live ?? 0), removedOutside: outside?.removed ?? 0, removedCheckIns: checkIns?.removed ?? 0, buyouts: bought?.n ?? 0 };
}

/**
 * Why a step or a requirement by name can't be removed for its volunteering, in the words staff read; null when
 * nothing holds it. Outside credit staff removed holds it too: its row names the requirement and would be deleted with
 * it. A removed check-in's row names its sign-up, which stays.
 */
export async function placesRefusal(what: "step" | "requirement", name: string, requirementIds: readonly string[], tx: Tx): Promise<string | null> {
  const r = await volunteerRecords(requirementIds, tx);
  const held = r.places + r.credits + r.buyouts;
  if (held > 0) return placesHoldingWords(name, held);
  return r.removedOutside > 0 ? `${name} can't be removed: it holds the record of volunteer credit that staff took away. ${what === "step" ? "Keep the step; you can rename it." : "Make it optional so it no longer holds the step open, or keep it."}` : null;
}

/** The shifts linked to these requirements, by requirement id: kept in the removal's audit row, so the links can be made again. */
export async function linkedShifts(requirementIds: readonly string[], tx: Tx): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (requirementIds.length === 0) return out;
  const rows = await tx.select().from(volunteerShiftRequirement).where(inArray(volunteerShiftRequirement.requirementId, [...requirementIds]));
  for (const r of rows) out.set(r.requirementId, [...(out.get(r.requirementId) ?? []), r.shiftId].sort());
  return out;
}

/**
 * Holds the shifts linked to these requirements until the transaction ends. Taken before the requirements' own rows, the
 * order in which staff's change of a shift takes them, so one waits for the other.
 */
export async function lockLinkedShifts(requirementIds: readonly string[], tx: Tx): Promise<void> {
  const ids = [...new Set([...(await linkedShifts(requirementIds, tx)).values()].flat())];
  if (ids.length) await tx.select({ id: volunteerShift.id }).from(volunteerShift).where(inArray(volunteerShift.id, ids)).orderBy(asc(volunteerShift.id)).for("update");
}

/** The refusal staff read, for a step or a requirement by name. */
const placesHoldingWords = (name: string, held: number): string =>
  `${name} can't be removed: ${held === 1 ? "a volunteer place or credit counts" : `${held} volunteer places or credits count`} toward it. Make it optional so it no longer holds the step open, or keep it.`;
