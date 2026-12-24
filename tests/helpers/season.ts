import { randomUUID } from "node:crypto";
import { db } from "@/lib/db/client";
import { requirement, requirementAnswer, requirementCover, requirementProgress, season, seasonStep } from "@/lib/db/schema";
import { formatMoney } from "@/lib/cents";
import type { ReturnOf } from "@/lib/lent/return-rules";
import type { ParentFamilySpec } from "./parent";
import { subjectColumns, syncAppRecords } from "./app-records";

/**
 * Seasons for tests, written straight into the tables as staff's pages would have left them. Checklist items unless
 * `kind` says payment, which is met by the QuickBooks product or service `item` (src/lib/seasons/kinds.ts). Families and
 * students are given by their QuickBooks ids, as the fixtures know them, and stored as the app's own records the season
 * keeps (stage 2 of the app-owned families spec): each found through its link of the requirement's kind, in the
 * company the roster was read from, or made inactive when the roster doesn't hold it (recordOfCustomer()). So a test
 * that names anyone seeds a roster read (or money) first.
 */
export type SeedRequirement = {
  title: string; appliesTo: "family" | "student"; required?: boolean; dueOn?: string;
  kind?: "checklist" | "payment" | "question" | "return";
  /** Bringing back lent items: which of them (requirement.return_of). */
  returnOf?: ReturnOf;
  /** A question: its choices' words in order, and its line of help. */
  choices?: string[]; help?: string;
  /** A question's answers, by QuickBooks ids and the choice's words, each given by a parent or, for the family, by staff. */
  answered?: { qboId: string; choice: string; parentId?: string; staffId?: string }[];
  /** A payment requirement's QuickBooks product or service (requirement.item_qbo_id). */
  item?: string;
  /** A payment tracked by hand: what each family or student owes, in cents (requirement.owed_cents). */
  owedCents?: number;
  /** A payment marked paid by hand, by QuickBooks ids: the amount, the club's date and the staff note (stage 5's slice P5b). */
  marked?: { qboId: string; cents: number; on: string; note?: string }[];
  /** A chosen list, by QuickBooks ids; left out, the requirement is asked of everyone. */
  chosen?: string[];
  /** The families or students it is ticked off for, by QuickBooks ids. */
  ticked?: string[];
  waived?: { qboId: string; reason: string }[];
};
export type SeedStep = { name: string; startsOn?: string; endsOn?: string; requirements?: SeedRequirement[] };
export type SeededSeason = { seasonId: string; stepIds: Record<string, string>; requirementIds: Record<string, string>;
  /** A question's choices by its title, each by its words. */
  choiceIds: Record<string, Record<string, string>> };

/** One season with its steps, requirements, chosen lists, ticks and waivers. Ids come back by step name and requirement title. */
export async function seedSeason(o: { name: string; current?: boolean; steps: SeedStep[] }): Promise<SeededSeason> {
  const namesAnyone = o.steps.some((step) => (step.requirements ?? []).some((r) => r.chosen?.length || r.ticked?.length || r.waived?.length || r.answered?.length));
  // The records of everyone in the roster cache as it stands, so the ids below find them.
  if (namesAnyone) await syncAppRecords();
  const [s] = await db.insert(season).values({ name: o.name, isCurrent: o.current ?? true }).returning();
  const seeded: SeededSeason = { seasonId: s!.id, stepIds: {}, requirementIds: {}, choiceIds: {} };
  for (const [position, step] of o.steps.entries()) {
    const [made] = await db.insert(seasonStep).values({ seasonId: s!.id, name: step.name, position, startsOn: step.startsOn ?? null, endsOn: step.endsOn ?? null }).returning();
    seeded.stepIds[step.name] = made!.id;
    for (const [at, r] of (step.requirements ?? []).entries()) {
      const choices = (r.choices ?? []).map((label) => ({ id: randomUUID(), label }));
      if (r.kind === "question") seeded.choiceIds[r.title] = Object.fromEntries(choices.map((c) => [c.label, c.id]));
      const [row] = await db.insert(requirement).values({ question: r.kind === "question" ? { help: r.help ?? null, choices } : null, stepId: made!.id, kind: r.kind ?? "checklist", returnOf: r.returnOf ?? null, itemQboId: r.item ?? null, owedCents: r.owedCents ?? null, title: r.title, required: r.required ?? true, appliesTo: r.appliesTo,
        dueOn: r.dueOn ?? null, covers: r.chosen ? "chosen" : "everyone", position: at }).returning();
      seeded.requirementIds[r.title] = row!.id;
      for (const subjectQboId of r.chosen ?? []) await db.insert(requirementCover).values({ requirementId: row!.id, ...(await subjectColumns(subjectQboId, r.appliesTo)) });
      for (const a of r.answered ?? []) await db.insert(requirementAnswer).values({ requirementId: row!.id, ...(await subjectColumns(a.qboId, r.appliesTo)), choiceId: choices.find((c) => c.label === a.choice)!.id,
        answeredByParent: a.parentId ?? null, answeredByStaff: a.staffId ?? null });
      const subjects = new Set([...(r.ticked ?? []), ...(r.waived ?? []).map((w) => w.qboId), ...(r.marked ?? []).map((m) => m.qboId)]);
      for (const subjectQboId of subjects) {
        const waiver = r.waived?.find((w) => w.qboId === subjectQboId), mark = r.marked?.find((m) => m.qboId === subjectQboId);
        await db.insert(requirementProgress).values({ requirementId: row!.id, ...(await subjectColumns(subjectQboId, r.appliesTo)), metAt: r.ticked?.includes(subjectQboId) || mark ? new Date() : null,
          waivedAt: waiver ? new Date() : null, waivedReason: waiver?.reason ?? null,
          ...(mark ? { paidCents: mark.cents, paidOn: mark.on, paidNote: mark.note ?? null } : {}) });
      }
    }
  }
  return seeded;
}

/**
 * The QuickBooks product or service of the payment requirement seedTwoFamilies() gives both families: family A's paid
 * invoice carries it, family B's open one does (FAMILY_A and FAMILY_B in tests/helpers/parent.ts).
 */
export const TRIP_DEPOSIT_ITEM = "4242";
export const TRIP_DEPOSIT = "Trip deposit";
/**
 * The payment tracked by hand seedTwoFamilies() gives both families (stage 5's slice P5b): $40 each, and both marked paid
 * with a staff note, which no parent page shows, the family's own included.
 */
export const BAND_CAMP = "Band camp fee";

/** The season seedTwoFamilies() gives both families: its name and steps are the club's, shown to everyone. */
export const TWO_FAMILY_SEASON = "Autumn Field Season";

export type FamilySeason = {
  /** Strings that belong to this family's season alone: titles of requirements asked only of it, their ids, and its waiver reasons. */
  markers: string[];
  /** What this family's parent must find on Home: the step it is on, and what that step asks of it. */
  home: string[];
  /** What this family's parent must find on the Season page. */
  page: string[];
  /** What this family's parent must find on the Questions page: its own question, and its own answer in words. */
  questions: string[];
  /** A waiver's reason is for staff and the audit log: no parent page shows it, the family's own included. */
  staffOnly: string[];
};

/**
 * The current season for family A and family B (tests/helpers/parent.ts): three steps with no dates. Some requirements
 * are asked of everyone, with different ticks for each family; one per family is asked of that family alone, and one
 * of a single student of each. Each family has a waiver. A is still on the first step; B has moved on to the second.
 * An optional payment in the last step is asked of both: A has paid it and B has not (TRIP_DEPOSIT_ITEM).
 * Each family has an optional question in the last step, asked of one student of its own and answered by its parent.
 * And each has an optional one to bring its uniform back, asked of its first student, whom seedTwoFamilyLent() lends a piece.
 * A requirement asked only of one family must not reach the other's pages at all, not even its title.
 */
export async function seedTwoFamilySeason(a: ParentFamilySpec, b: ParentFamilySpec, parents: { a: string; b: string }): Promise<{ season: SeededSeason; a: FamilySeason; b: FamilySeason }> {
  const A = { carpool: "Carpool pledge QA71", piccolo: "Piccolo loan agreement QA72", reason: "Plays her own piccolo QA73", paidNote: "Paid by check 4471 QA76", question: "Plume color QA77", choice: "Crimson plume QA78", bringBack: "Plume back in its tube QA79" };
  const B = { trailer: "Trailer key returned QB82", sousaphone: "Sousaphone harness check QB83", reason: "Lent the key to the director QB84", paidNote: "Cash at the car wash QB87", question: "Spat size QB88", choice: "Spats size nine QB89", bringBack: "Mellophone back in its case QB90" };
  const seeded = await seedSeason({ name: TWO_FAMILY_SEASON, steps: [
    { name: "Sign-up", requirements: [
      { title: "Handbook read", appliesTo: "family", ticked: [a.family.qboId, b.family.qboId] },
      { title: A.carpool, appliesTo: "family", chosen: [a.family.qboId] },
      { title: B.trailer, appliesTo: "family", chosen: [b.family.qboId], waived: [{ qboId: b.family.qboId, reason: B.reason }] },
    ] },
    { name: "Uniforms", requirements: [
      { title: "Uniform fitting attended", appliesTo: "student", ticked: [a.students[0]!.qboId, b.students[1]!.qboId] },
      { title: A.piccolo, appliesTo: "student", chosen: [a.students[1]!.qboId], waived: [{ qboId: a.students[1]!.qboId, reason: A.reason }] },
      { title: B.sousaphone, appliesTo: "student", chosen: [b.students[0]!.qboId], ticked: [b.students[0]!.qboId] },
    ] },
    // A payment asked of everyone and optional, so it holds no step open: A has paid it, B has not.
    // And a payment marked paid by hand for both, each with a staff note (stage 5's slice P5b): both read "Paid".
    { name: "Wrap-up", requirements: [{ title: TRIP_DEPOSIT, appliesTo: "family", required: false, kind: "payment", item: TRIP_DEPOSIT_ITEM },
      { title: BAND_CAMP, appliesTo: "family", required: false, kind: "payment", owedCents: 4000, marked: [
        { qboId: a.family.qboId, cents: 4000, on: "2026-09-01", note: A.paidNote }, { qboId: b.family.qboId, cents: 3500, on: "2026-09-02", note: B.paidNote }] },
      { title: A.question, appliesTo: "student", required: false, kind: "question", choices: [A.choice, "No plume"], chosen: [a.students[0]!.qboId], answered: [{ qboId: a.students[0]!.qboId, choice: A.choice, parentId: parents.a }] },
      { title: B.question, appliesTo: "student", required: false, kind: "question", choices: ["Spats size eight", B.choice], chosen: [b.students[0]!.qboId], answered: [{ qboId: b.students[0]!.qboId, choice: B.choice, parentId: parents.b }] },
      { title: A.bringBack, appliesTo: "student", required: false, kind: "return", returnOf: "uniform", chosen: [a.students[0]!.qboId] },
      { title: B.bringBack, appliesTo: "student", required: false, kind: "return", returnOf: "uniform", chosen: [b.students[0]!.qboId] }] },
  ] });
  const id = (title: string) => seeded.requirementIds[title]!;
  // How the trip deposit stands for a family, in the words its Season page shows: "Paid", or what is left to pay.
  const tripWords = (spec: ParentFamilySpec) => {
    const open = (spec.invoices ?? []).filter((i) => i.items?.includes(TRIP_DEPOSIT_ITEM) && !i.paid);
    return open.length ? `Not paid yet (${formatMoney(open.reduce((sum, i) => sum + i.cents, 0))} left to pay)` : "Paid";
  };
  const tripA = tripWords(a), tripB = tripWords(b);
  return {
    season: seeded,
    a: { markers: [A.bringBack, id(A.bringBack), A.carpool, A.piccolo, A.reason, A.paidNote, A.question, A.choice, id(A.question), seeded.choiceIds[A.question]![A.choice]!, id(A.carpool), id(A.piccolo), ...(tripA === "Paid" ? [] : [tripA])], staffOnly: [A.reason, A.paidNote],
      home: [TWO_FAMILY_SEASON, "Step 1 of 3", "Sign-up", A.carpool, "1 thing left to do in Sign-up"],
      page: [TWO_FAMILY_SEASON, "Sign-up", "Uniforms", "Wrap-up", "Handbook read", A.carpool, A.piccolo, "Uniform fitting attended", "Waived", TRIP_DEPOSIT, tripA, BAND_CAMP, A.question, A.bringBack, "1 uniform piece to bring back"], questions: [a.students[0]!.name, A.question, A.choice] },
    b: { markers: [B.bringBack, id(B.bringBack), B.trailer, B.sousaphone, B.reason, B.paidNote, B.question, B.choice, id(B.question), seeded.choiceIds[B.question]![B.choice]!, id(B.trailer), id(B.sousaphone), ...(tripB === "Paid" ? [] : [tripB])], staffOnly: [B.reason, B.paidNote],
      home: [TWO_FAMILY_SEASON, "Step 2 of 3", "Uniforms", B.sousaphone, "Uniform fitting attended", "1 thing left to do in Uniforms"],
      page: [TWO_FAMILY_SEASON, "Sign-up", "Uniforms", "Wrap-up", "Handbook read", B.trailer, B.sousaphone, "Uniform fitting attended", "Waived", TRIP_DEPOSIT, tripB, BAND_CAMP, B.question, B.bringBack, "1 uniform piece to bring back"], questions: [b.students[0]!.name, B.question, B.choice] },
  };
}
