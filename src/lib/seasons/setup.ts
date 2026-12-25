// Staff only: how a club sets its seasons up (v1 spec §10.1). Every write is one transaction with its audit row.
// Never imported by parent code (tests/integration/page-guards.test.ts): the chosen lists here name other families.
import "server-only";
import { and, asc, count, desc, eq, inArray, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { clubGroup, duesPaymentLine, qboBill, requirement, requirementCover, requirementCoverGroup, requirementAnswer, requirementProgress, season, seasonStep, type QuestionSetting, type RequirementKind } from "@/lib/db/schema";
import { writeAudit, type Actor } from "@/lib/audit/log";
import type { AppFamilyId, AppStudentId } from "@/lib/families/ids";
import { RECORDS_LOCK } from "@/lib/families/records-lock";
import { creditAwaitsDues, creditHeld, lockCreditOn, returnExcess } from "@/lib/fundraising/using";
import { dropUnopenedForms, formsHolding, formsHoldingWords, lockRequests, seasonFormsHeld, wordsHeld } from "@/lib/forms/removal";
import { copyWords } from "@/lib/forms/words";
import { linkedShifts, lockLinkedShifts, placesRefusal, volunteerRecords } from "@/lib/volunteer/removal";
import { paymentTracking } from "@/lib/settings/payments";
import { clubToday } from "@/lib/settings/club";
import { partsInUse, type PartsInUse } from "@/lib/settings/parts";
import { toCents } from "@/lib/cents";
import { isReturnOf, RETURN_LABELS, type ReturnOf } from "@/lib/lent/return-rules";
import { KIND_LABELS, isAvailableKind } from "./kinds";
import { MAX_OWED_CENTS } from "./by-hand";
import { isCalendarDate, type AmountUnit, type AppliesTo, type Requirement } from "./progress";
import { toRequirement, type RequirementRow } from "./recorded";
import { everyAnswer, everyCover } from "./everyone";
import { checkQuestion, type QuestionInput } from "./question";
import { groupsStand } from "@/lib/groups/groups";
import { candidatesFor, loadSeasonFamilies, noStudentsToAsk, type SeasonSubject } from "./subjects";
import { lockRosterAs, rosterMovedWords } from "./roster-lock";

export type SeasonOp = { actor: Actor; ip: string | null; permission?: string };
export type Refused = { ok: false; errors: string[] };
type Done<T = object> = ({ ok: true } & T) | Refused;
const refuse = (...errors: string[]): Refused => ({ ok: false, errors });

/** The steps a club's first season starts with (v1 spec §10.1), to rename or trim. */
export const TEMPLATE_STEPS = ["Join", "Forms", "Volunteer", "Season", "Wrap-up"] as const;
export const NAME_MAX = 60, TITLE_MAX = 120, STEPS_MAX = 20, REQUIREMENTS_MAX = 50, AMOUNT_MAX = 1000, COVER_MAX = 5000;
const GONE = "That isn't there any more. Reload the page.";
/** Said when a payment requirement is asked for while the club doesn't track payments. */
export const PAYMENTS_NOT_TRACKED = "The club doesn't track payments, so a payment can't be added. An Admin can change that under Settings, Integrations.";
/** Said when a form or volunteering requirement is asked for while that part is coming soon (src/lib/settings/parts.ts). */
export const FORMS_COMING_SOON = "Forms are set to coming soon, so a form can't be added. An Admin can change that in Settings, on the Forms, volunteering and lending page.";
export const VOLUNTEERING_COMING_SOON = "Volunteering is set to coming soon, so a volunteering requirement can't be added. An Admin can change that in Settings, on the Forms, volunteering and lending page.";
/** Said when bringing back lent items is asked for while lending is off, or of each family. */
export const LENDING_IS_OFF = "Lending is off, so this can't be added. An Admin can turn it on in Settings, on the Forms, volunteering and lending page.";
export const RETURN_PER_STUDENT = "Bringing back lent items is asked of each student, not of each family.";

/** Whether a kind of requirement belongs to a part the club has set to coming soon, or to lending while it is off. */
const partIsOff = (kind: RequirementKind, parts: PartsInUse) => (kind === "form" && !parts.forms) || (kind === "volunteer" && !parts.volunteering) || (kind === "return" && !parts.lending);

/**
 * An amount of money as staff type it ("150", "$150.00", "1,250.5"), in cents; null when it isn't one, or is 0 or less.
 * Shared by the amount a requirement asks and a payment's mark.
 */
export function typedCents(raw: string): number | null {
  const plain = raw.trim().replace(/^\$/, "").replace(/,(?=\d{3}(\D|$))/g, "");
  if (!/^\d{1,9}(\.\d{0,2})?$/.test(plain)) return null;
  const cents = toCents(plain);
  return cents !== null && cents > 0 ? cents : null;
}

/**
 * The amount a payment requirement asks of each family or student while payments are tracked by hand ("$150 owed"),
 * or none (an empty field): parents then read "Not paid yet". Audited as the requirement's change, before and after.
 * Fundraising credit on it that is more than the new amount goes back to families' balances, in the same transaction
 * (`returnedCents`, returnExcess()).
 */
export async function setRequirementOwed(requirementId: string, raw: string, o: SeasonOp): Promise<Done<{ returnedCents: number }>> {
  const typed = raw.trim();
  const owedCents = typed === "" ? null : typedCents(typed);
  if (typed !== "" && (owedCents === null || owedCents > MAX_OWED_CENTS)) return refuse("Enter the amount in dollars and cents, such as 150 or 150.00, up to $100,000.");
  return db.transaction(async (tx) => {
    // The records and the balances before the payment: the one lock order (docs/agents/fundraising.md).
    await lockCreditOn(tx, requirementId);
    const [r] = await tx.select().from(requirement).where(eq(requirement.id, requirementId)).for("update");
    if (!r) return refuse(GONE);
    if (r.kind !== "payment") return refuse("Only a payment has an amount owed.");
    if ((await paymentTracking(tx)).kind !== "byHand") return refuse("An amount owed is set only while payments are tracked by hand. Reload the page.");
    if (r.owedCents === owedCents) return { ok: true as const, returnedCents: 0 };
    if (owedCents !== null && (await creditAwaitsDues(tx, r.id, owedCents))) return refuse("Someone with fundraising credit on this payment is paying it online now. Lower the amount once that is paid or canceled.");
    const [after] = await tx.update(requirement).set({ owedCents, updatedAt: new Date() }).where(eq(requirement.id, r.id)).returning();
    await writeAudit({ actor: o.actor, action: "season.requirement.update", permission: o.permission, targetType: "requirement", targetId: r.id, ip: o.ip,
      before: { ...requirementFacts(r), owedCents: r.owedCents }, after: { ...requirementFacts(after!), owedCents: after!.owedCents } }, tx);
    return { ok: true as const, returnedCents: await returnExcess(tx, after!, o.permission, o) };
  });
}

export type SeasonSummary = { id: string; name: string; isCurrent: boolean; createdAt: string; steps: number; requirements: number };
/** `itemQboId`: the QuickBooks product or service a payment (or a buy-out) is billed with; null until staff choose one. `question`: a question's help and choices; null for the other kinds. */
export type SetupRequirement = Requirement & { position: number; itemQboId: string | null; question: QuestionSetting | null };
export type SetupStep = { id: string; name: string; position: number; startsOn: string | null; endsOn: string | null; requirements: SetupRequirement[] };
export type SeasonSetup = { id: string; name: string; isCurrent: boolean; steps: SetupStep[] };

const stepsOf = (seasonId: string, tx: Tx | typeof db = db) =>
  tx.select().from(seasonStep).where(eq(seasonStep.seasonId, seasonId)).orderBy(asc(seasonStep.position), asc(seasonStep.createdAt));
const requirementsOf = (stepIds: string[], tx: Tx | typeof db = db) => stepIds.length === 0 ? Promise.resolve([] as RequirementRow[])
  : tx.select().from(requirement).where(inArray(requirement.stepId, stepIds)).orderBy(asc(requirement.position), asc(requirement.createdAt));

/** Every season, the newest first. */
export async function listSeasons(): Promise<SeasonSummary[]> {
  const [seasons, steps, requirements] = await Promise.all([
    db.select().from(season).orderBy(desc(season.createdAt), desc(season.id)),
    db.select({ seasonId: seasonStep.seasonId, n: count() }).from(seasonStep).groupBy(seasonStep.seasonId),
    db.select({ seasonId: seasonStep.seasonId, n: count() }).from(requirement).innerJoin(seasonStep, eq(requirement.stepId, seasonStep.id)).groupBy(seasonStep.seasonId),
  ]);
  const of = (rows: { seasonId: string; n: number }[], id: string) => rows.find((r) => r.seasonId === id)?.n ?? 0;
  return seasons.map((s) => ({ id: s.id, name: s.name, isCurrent: s.isCurrent, createdAt: s.createdAt.toISOString(), steps: of(steps, s.id), requirements: of(requirements, s.id) }));
}

/** One season with its steps and their requirements in order, chosen lists included; null when there is none. */
export async function getSeasonSetup(seasonId: string, tx?: Tx): Promise<SeasonSetup | null> {
  const [s] = await (tx ?? db).select().from(season).where(eq(season.id, seasonId));
  if (!s) return null;
  const steps = await stepsOf(s.id, tx);
  const rows = await requirementsOf(steps.map((x) => x.id), tx);
  const covers = await everyCover(rows, tx);
  return { id: s.id, name: s.name, isCurrent: s.isCurrent, steps: steps.map((x) => ({
    id: x.id, name: x.name, position: x.position, startsOn: x.startsOn, endsOn: x.endsOn,
    requirements: rows.filter((r) => r.stepId === x.id).map((r) => ({ ...toRequirement(r, covers), position: r.position, itemQboId: r.itemQboId, question: r.question })),
  })) };
}

export type RequirementSetup = { requirement: SetupRequirement; step: { id: string; name: string }; season: { id: string; name: string; isCurrent: boolean }; recorded: number;
  /** A question's answers, how many there are, someone no longer asked included. */
  answered: number;
  /** How many bills were made of it in the books, whatever became of each. */
  billed: number;
  /** Where it stands among its step's requirements: `index` from 0, of `of`. */
  place: { index: number; of: number } };
/** One requirement with the step and season it is in, its place in the step, and how many ticks and waivers are recorded against it; null when there is none. */
export async function getRequirementSetup(requirementId: string, tx?: Tx): Promise<RequirementSetup | null> {
  const q = tx ?? db;
  const [row] = await q.select({ r: requirement, step: { id: seasonStep.id, name: seasonStep.name }, season: { id: season.id, name: season.name, isCurrent: season.isCurrent } })
    .from(requirement).innerJoin(seasonStep, eq(requirement.stepId, seasonStep.id)).innerJoin(season, eq(seasonStep.seasonId, season.id)).where(eq(requirement.id, requirementId));
  if (!row) return null;
  const [covers, [recorded], inStep, answers, billed] = await Promise.all([
    everyCover([row.r], tx),
    q.select({ n: count() }).from(requirementProgress).where(eq(requirementProgress.requirementId, row.r.id)),
    requirementsOf([row.step.id], tx),
    row.r.kind === "question" ? everyAnswer([row.r.id], tx) : [],
    row.r.kind === "payment" ? billsHeld([row.r.id], q) : 0,
  ]);
  return { requirement: { ...toRequirement(row.r, covers), position: row.r.position, itemQboId: row.r.itemQboId, question: row.r.question }, step: row.step, season: row.season, recorded: recorded?.n ?? 0, answered: answers.length, billed,
    place: { index: inStep.findIndex((x) => x.id === row.r.id), of: inStep.length } };
}

const cleanName = (raw: string, what: string, max: number): { ok: true; value: string } | Refused => {
  const value = raw.trim().replace(/\s+/g, " ");
  if (!value) return refuse(`${what} needs a name.`);
  if (value.length > max) return refuse(`${what} is too long (${max} characters at most).`);
  return { ok: true, value };
};

/* ---- Seasons ---- */

/**
 * A new season: with no steps, with the template steps, or copied from the last season made. A copy takes the steps
 * and the requirements with their settings, chosen lists and active groups (a payment's product, a buy-out's price, a form's template
 * and reminder schedule, a question's help and choices, which lent items come back among them), and leaves out every date, tick, waiver and answer. A copied payment counts invoices from
 * the day the copy is made, so last season's invoices for the same product don't make it read "Paid". A new season
 * is never the current one: staff say when parents should see it.
 */
export async function createSeason(rawName: string, start: "empty" | "template" | "last", o: SeasonOp): Promise<Done<{ seasonId: string }>> {
  const name = cleanName(rawName, "The season", NAME_MAX);
  if (!name.ok) return name;
  const today = await clubToday();
  return db.transaction(async (tx) => {
    // Held while it is copied, so it can't be deleted halfway: one being deleted is waited for, and the season before it copied.
    const [last] = start === "last" ? await tx.select().from(season).orderBy(desc(season.createdAt), desc(season.id)).limit(1).for("key share") : [];
    if (start === "last" && !last) return refuse("There is no season to copy yet.");
    const from = last ? await getSeasonSetup(last.id, tx) : null;
    const [made] = await tx.insert(season).values({ name: name.value }).returning();
    const stepNames = start === "template" ? [...TEMPLATE_STEPS] : (from?.steps ?? []).map((s) => s.name);
    const steps = stepNames.length ? await tx.insert(seasonStep).values(stepNames.map((n, position) => ({ seasonId: made!.id, name: n, position }))).returning() : [];
    // What each kind is met or billed by goes with it: a payment's QuickBooks product or service and its amount owed by hand, a volunteer
    // requirement's buy-out (its price and item), and a form's Documenso template, or its words when it is signed in the
    // portal, with who must sign and when reminders go. Each open checks a template again, so a copied one is never
    // trusted beyond what it was; copied words are version 1 of the new form.
    const sourceIds = (from?.steps ?? []).flatMap((x) => x.requirements.map((r) => r.id));
    const keptOf = new Map(sourceIds.length === 0 ? [] : (await tx.select({ id: requirement.id, itemQboId: requirement.itemQboId,
      buyoutUnitCents: requirement.buyoutUnitCents, owedCents: requirement.owedCents, form: requirement.form, formReminders: requirement.formReminders, question: requirement.question, lentLoanId: requirement.lentLoanId }).from(requirement)
      .where(inArray(requirement.id, sourceIds))).map(({ id, ...kept }) => [id, kept]));
    let copied = 0;
    const forms: { from: string; to: string }[] = [];
    // While the club doesn't track payments, no payment requirement can be added, a copy's included.
    // Nor, while forms or volunteering is coming soon, or lending is off, one of that kind. A payment for a lost lent
    // piece never is: its family was asked for that piece once, in the season it was in (src/lib/lent/lost.ts).
    const untracked = (await paymentTracking(tx)).kind === "none", parts = await partsInUse(tx);
    for (const [i, source] of (from?.steps ?? []).entries()) {
      const target = steps.find((s) => s.position === i)!;
      for (const [position, r] of source.requirements.filter((x) => (!untracked || x.kind !== "payment") && !partIsOff(x.kind, parts) && !keptOf.get(x.id)?.lentLoanId).entries()) {
        const [row] = await tx.insert(requirement).values({ stepId: target.id, kind: r.kind, title: r.title, required: r.required, appliesTo: r.appliesTo,
          amount: r.amount, amountUnit: r.amountUnit, dueOn: null, covers: r.covers, position,
          itemQboId: keptOf.get(r.id)?.itemQboId ?? null, buyoutUnitCents: keptOf.get(r.id)?.buyoutUnitCents ?? null, owedCents: keptOf.get(r.id)?.owedCents ?? null,
          countInvoicesFrom: r.kind === "payment" ? today : null,
          form: keptOf.get(r.id)?.form ?? null, formReminders: keptOf.get(r.id)?.formReminders ?? null, question: keptOf.get(r.id)?.question ?? null, returnOf: r.returnOf ?? null }).returning({ id: requirement.id });
        // The chosen list goes as it is: the same app records, whoever is on the roster now.
        const chosen = r.covers === "chosen" ? await tx.select({ familyId: requirementCover.familyId, studentId: requirementCover.studentId }).from(requirementCover).where(eq(requirementCover.requirementId, r.id)) : [];
        if (chosen.length) await tx.insert(requirementCover).values(chosen.map((c) => ({ requirementId: row!.id, familyId: c.familyId, studentId: c.studentId })));
        if (r.kind === "form") forms.push({ from: r.id, to: row!.id });
        // Its groups go with it while they are active: an inactive one is on nothing new. One left with none asks nobody,
        // and the season's page says so.
        const groups = r.covers === "groups" ? await tx.select({ groupId: requirementCoverGroup.groupId }).from(requirementCoverGroup)
          .innerJoin(clubGroup, and(eq(clubGroup.id, requirementCoverGroup.groupId), eq(clubGroup.active, true))).where(eq(requirementCoverGroup.requirementId, r.id))
          .orderBy(asc(clubGroup.id)).for("share", { of: clubGroup }) : []; // held, so none is made inactive under the copy
        if (groups.length) await tx.insert(requirementCoverGroup).values(groups.map((g) => ({ requirementId: row!.id, groupId: g.groupId })));
        copied++;
      }
    }
    await copyWords(tx, forms, o.actor);
    await writeAudit({ actor: o.actor, action: "season.create", permission: o.permission, targetType: "season", targetId: made!.id, ip: o.ip,
      after: { name: name.value, start, steps: stepNames, requirements: copied, ...(last ? { copiedFrom: { id: last.id, name: last.name } } : {}) } }, tx);
    return { ok: true as const, seasonId: made!.id };
  });
}

export async function renameSeason(seasonId: string, rawName: string, o: SeasonOp): Promise<Done> {
  const name = cleanName(rawName, "The season", NAME_MAX);
  if (!name.ok) return name;
  return db.transaction(async (tx) => {
    const [s] = await tx.select().from(season).where(eq(season.id, seasonId)).for("update");
    if (!s) return refuse(GONE);
    await tx.update(season).set({ name: name.value, updatedAt: new Date() }).where(eq(season.id, s.id));
    await writeAudit({ actor: o.actor, action: "season.rename", permission: o.permission, targetType: "season", targetId: s.id, ip: o.ip,
      before: { name: s.name }, after: { name: name.value } }, tx);
    return { ok: true as const };
  });
}

/** Makes one season the current one, the season parents see, or (with null) none of them. */
export async function setCurrentSeason(seasonId: string | null, o: SeasonOp): Promise<Done> {
  return db.transaction(async (tx) => {
    const all = await tx.select().from(season).for("update");
    const before = all.find((s) => s.isCurrent) ?? null, next = seasonId === null ? null : all.find((s) => s.id === seasonId) ?? null;
    if (seasonId !== null && !next) return refuse(GONE);
    // One at most: the old one is cleared before the new one is set (season_current_uq).
    if (before && before.id !== next?.id) await tx.update(season).set({ isCurrent: false, updatedAt: new Date() }).where(eq(season.id, before.id));
    if (next && !next.isCurrent) await tx.update(season).set({ isCurrent: true, updatedAt: new Date() }).where(eq(season.id, next.id));
    const named = (s: typeof before) => (s ? { id: s.id, name: s.name } : null);
    await writeAudit({ actor: o.actor, action: "season.current.set", permission: o.permission, targetType: "season", targetId: next?.id ?? before?.id, ip: o.ip,
      before: { current: named(before) }, after: { current: named(next) } }, tx);
    return { ok: true as const };
  });
}

/** "ticks, waivers and buy-outs". */
const listed = (words: readonly string[]) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);

/** How many online payments were started for these requirements, by any family and whatever became of them: each is history. */
async function duesHeld(requirementIds: string[], tx: Tx): Promise<number> {
  if (requirementIds.length === 0) return 0;
  const [r] = await tx.select({ n: sql<number>`count(distinct ${duesPaymentLine.paymentId})::int` }).from(duesPaymentLine).where(inArray(duesPaymentLine.requirementId, requirementIds));
  return r?.n ?? 0;
}

/** How many of these requirements' families and students were billed in the books, whatever became of the invoice: each is history. */
async function billsHeld(requirementIds: string[], tx: Tx | typeof db): Promise<number> {
  if (requirementIds.length === 0) return 0;
  const [r] = await tx.select({ n: sql<number>`count(*)::int` }).from(qboBill).where(inArray(qboBill.requirementId, requirementIds));
  return r?.n ?? 0;
}

/** What is recorded in a season with these requirements, each in a word or two; empty when nothing is. */
async function recordedInSeason(requirementIds: string[], tx: Tx): Promise<string[]> {
  if (requirementIds.length === 0) return [];
  const some = (when: ReturnType<typeof sql>) => sql<boolean>`coalesce(bool_or(${when}), false)`;
  const [p] = await tx.select({
    ticks: some(sql`${requirementProgress.metAt} is not null and ${requirement.kind} <> 'payment'`),
    marks: some(sql`${requirementProgress.metAt} is not null and ${requirement.kind} = 'payment'`),
    waivers: some(sql`${requirementProgress.waivedAt} is not null`),
  }).from(requirementProgress).innerJoin(requirement, eq(requirement.id, requirementProgress.requirementId)).where(inArray(requirementProgress.requirementId, requirementIds));
  // An answer to a question is history too, whoever gave it and whether its student is still asked.
  const answered = await tx.select({ id: requirementAnswer.id }).from(requirementAnswer).where(inArray(requirementAnswer.requirementId, requirementIds)).limit(1);
  const forms = await seasonFormsHeld(requirementIds, tx), v = await volunteerRecords(requirementIds, tx);
  const paidOnline = await duesHeld(requirementIds, tx), credit = await creditHeld(requirementIds, tx), billed = await billsHeld(requirementIds, tx);
  return [
    ...(p?.ticks ? ["ticks"] : []), ...(p?.waivers ? ["waivers"] : []), ...(p?.marks ? ["payments marked paid"] : []), ...(paidOnline > 0 ? ["online payments"] : []), ...(credit > 0 ? ["fundraising credit"] : []), ...(billed > 0 ? ["bills"] : []), ...(answered.length > 0 ? ["answers to questions"] : []), ...(forms ? ["forms made for families to sign"] : []),
    ...(v.places > 0 ? ["volunteer places"] : []), ...(v.credits > 0 ? ["volunteer credit"] : v.removedOutside + v.removedCheckIns > 0 ? ["removed volunteer credit"] : []),
    ...(v.buyouts > 0 ? ["buy-outs"] : []),
  ];
}

/** Why a season can't be deleted and what to do instead, in the words staff read; null when it can be. */
async function seasonKeptWhy(s: { name: string; isCurrent: boolean }, requirementIds: string[], tx: Tx): Promise<string | null> {
  const recorded = await recordedInSeason(requirementIds, tx);
  if (recorded.length > 0) return `${s.name} can't be deleted because it has ${listed(recorded)} on record. ${s.isCurrent ? "Keep it, and stop showing it to parents when it's over." : "Keep it: parents don't see it."}`;
  return s.isCurrent ? `${s.name} can't be deleted while it's the current season. Stop showing it to parents first.` : null;
}

/** The same for the season's page, so nobody is asked to confirm a delete that would be refused. */
export async function whySeasonIsKept(setup: SeasonSetup): Promise<string | null> {
  return db.transaction((tx) => seasonKeptWhy(setup, setup.steps.flatMap((x) => x.requirements.map((r) => r.id)), tx));
}

/**
 * Deletes a season nothing is recorded in, with its steps, requirements, who they are asked of, links to shifts and the
 * form requests nobody opened (issue #335); a group it was asked of stays. Refused for the current season and for one
 * with any history, which is kept: there is no way past the refusal. Everything is checked here, under locks: the records lock alone, which every tick, waiver,
 * payment mark, answer to a question, sign-up, check-in, credit and buy-out holds while it is written; the season's row, which making it
 * current takes; the shifts, steps and requirements, so nothing is added or linked meanwhile; and the form requests.
 * The audit row keeps the season as it was.
 */
export async function deleteSeason(seasonId: string, o: SeasonOp): Promise<Done<{ name: string }>> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${RECORDS_LOCK})`);
    const [s] = await tx.select().from(season).where(eq(season.id, seasonId)).for("update");
    if (!s) return refuse(GONE);
    await lockLinkedShifts((await requirementsOf((await stepsOf(s.id, tx)).map((x) => x.id), tx)).map((r) => r.id), tx);
    const steps = await tx.select().from(seasonStep).where(eq(seasonStep.seasonId, s.id)).orderBy(asc(seasonStep.position), asc(seasonStep.createdAt)).for("update");
    const rows = steps.length === 0 ? [] : (await tx.select().from(requirement).where(inArray(requirement.stepId, steps.map((x) => x.id)))
      .orderBy(asc(requirement.id)).for("update")).sort((a, b) => a.position - b.position || a.createdAt.getTime() - b.createdAt.getTime());
    const ids = rows.map((r) => r.id);
    await lockRequests(ids, tx);
    const kept = await seasonKeptWhy(s, ids, tx);
    if (kept !== null) return refuse(kept);
    const shifts = await linkedShifts(ids, tx), chosen = await everyCover(rows.filter((r) => r.covers === "chosen"), tx);
    // The groups themselves, not whoever is in them today: that is what the requirement held.
    const groups = new Map<string, string[]>();
    for (const r of rows) if (r.covers === "groups") groups.set(r.id, await coverGroupsOf(r.id, tx));
    const words = await wordsHeld(ids, tx);
    await dropUnopenedForms(ids, tx);
    await tx.delete(season).where(eq(season.id, s.id)); // its steps, requirements, chosen lists, groups' rows and links to shifts go with it
    await writeAudit({ actor: o.actor, action: "season.delete", permission: o.permission, targetType: "season", targetId: s.id, ip: o.ip,
      before: { name: s.name, steps: steps.map((x) => ({ ...stepFacts(x), position: x.position, requirements: rows.filter((r) => r.stepId === x.id).map((r) => ({
        ...requirementFacts(r), itemQboId: r.itemQboId, buyoutUnitCents: r.buyoutUnitCents, form: r.form, ...(words.has(r.id) ? { formWords: words.get(r.id) } : {}), formReminders: r.formReminders,
        subjectIds: (chosen.get(r.id) ?? []).map(String).sort(), ...(groups.has(r.id) ? { groupIds: groups.get(r.id) } : {}), shiftIds: shifts.get(r.id) ?? [] })) })) } }, tx);
    return { ok: true as const, name: s.name };
  });
}

/* ---- Steps ---- */

const stepFacts = (s: typeof seasonStep.$inferSelect) => ({ name: s.name, startsOn: s.startsOn, endsOn: s.endsOn });

export async function addStep(seasonId: string, rawName: string, o: SeasonOp): Promise<Done<{ stepId: string }>> {
  const name = cleanName(rawName, "The step", NAME_MAX);
  if (!name.ok) return name;
  return db.transaction(async (tx) => {
    const [s] = await tx.select().from(season).where(eq(season.id, seasonId)).for("update");
    if (!s) return refuse(GONE);
    const steps = await stepsOf(s.id, tx);
    if (steps.length >= STEPS_MAX) return refuse(`A season can have ${STEPS_MAX} steps at most.`);
    const position = steps.reduce((max, x) => Math.max(max, x.position), -1) + 1;
    const [made] = await tx.insert(seasonStep).values({ seasonId: s.id, name: name.value, position }).returning();
    await writeAudit({ actor: o.actor, action: "season.step.add", permission: o.permission, targetType: "season_step", targetId: made!.id, ip: o.ip,
      after: { season: s.name, ...stepFacts(made!) } }, tx);
    return { ok: true as const, stepId: made!.id };
  });
}

/** A step's name and its optional date range. An empty date is no date. */
export async function updateStep(stepId: string, input: { name: string; startsOn: string | null; endsOn: string | null }, o: SeasonOp): Promise<Done> {
  const name = cleanName(input.name, "The step", NAME_MAX);
  if (!name.ok) return name;
  const startsOn = input.startsOn || null, endsOn = input.endsOn || null;
  if ((startsOn !== null && !isCalendarDate(startsOn)) || (endsOn !== null && !isCalendarDate(endsOn))) return refuse("Enter each date as a day on the calendar.");
  if (startsOn !== null && endsOn !== null && endsOn < startsOn) return refuse("The step ends before it starts. Check the two dates.");
  return db.transaction(async (tx) => {
    const [s] = await tx.select().from(seasonStep).where(eq(seasonStep.id, stepId)).for("update");
    if (!s) return refuse(GONE);
    await tx.update(seasonStep).set({ name: name.value, startsOn, endsOn, updatedAt: new Date() }).where(eq(seasonStep.id, s.id));
    await writeAudit({ actor: o.actor, action: "season.step.update", permission: o.permission, targetType: "season_step", targetId: s.id, ip: o.ip,
      before: stepFacts(s), after: { name: name.value, startsOn, endsOn } }, tx);
    return { ok: true as const };
  });
}

/** Moves a step one place earlier or later in its season. At the end already, nothing changes and nothing is recorded. */
export async function moveStep(stepId: string, direction: "earlier" | "later", o: SeasonOp): Promise<Done<{ moved: boolean }>> {
  return db.transaction(async (tx) => {
    const [s] = await tx.select().from(seasonStep).where(eq(seasonStep.id, stepId));
    if (!s) return refuse(GONE);
    await tx.select({ id: season.id }).from(season).where(eq(season.id, s.seasonId)).for("update"); // one reorder of a season at a time
    const steps = await stepsOf(s.seasonId, tx);
    const from = steps.findIndex((x) => x.id === s.id), to = direction === "earlier" ? from - 1 : from + 1;
    if (from < 0) return refuse(GONE);
    if (to < 0 || to >= steps.length) return { ok: true as const, moved: false };
    const order = steps.map((x) => x.id);
    [order[from], order[to]] = [order[to]!, order[from]!];
    for (const [position, id] of order.entries()) await tx.update(seasonStep).set({ position, updatedAt: new Date() }).where(eq(seasonStep.id, id));
    const names = (ids: string[]) => ids.map((id) => steps.find((x) => x.id === id)!.name);
    await writeAudit({ actor: o.actor, action: "season.step.move", permission: o.permission, targetType: "season_step", targetId: s.id, ip: o.ip,
      before: { order: names(steps.map((x) => x.id)) }, after: { order: names(order) } }, tx);
    return { ok: true as const, moved: true };
  });
}

const recordedFor = async (requirementIds: string[], tx: Tx): Promise<number> => {
  if (requirementIds.length === 0) return 0;
  const [n] = await tx.select({ n: count() }).from(requirementProgress).where(inArray(requirementProgress.requirementId, requirementIds));
  return n?.n ?? 0;
};
const requirementFacts = (r: RequirementRow) => ({ kind: r.kind, title: r.title, required: r.required, appliesTo: r.appliesTo, amount: r.amount, amountUnit: r.amountUnit, dueOn: r.dueOn, covers: r.covers,
  ...(r.owedCents !== null ? { owedCents: r.owedCents } : {}), ...(r.countInvoicesFrom !== null ? { countInvoicesFrom: r.countInvoicesFrom } : {}), ...(r.question !== null ? { question: r.question } : {}), ...(r.returnOf !== null ? { returnOf: r.returnOf } : {}), ...(r.lentLoanId !== null ? { lentLoanId: r.lentLoanId } : {}) });
/** "1 family has", "4 students have": how many answered, in words. */
const answerers = (n: number, appliesTo: AppliesTo) => `${n} ${appliesTo === "family" ? (n === 1 ? "family has" : "families have") : n === 1 ? "student has" : "students have"}`;

/**
 * Removes a step with the requirements in it. Refused, with the reason, while any of them has a tick or a waiver
 * recorded: history is never destroyed along with a step.
 */
export async function removeStep(stepId: string, o: SeasonOp): Promise<Done> {
  return db.transaction(async (tx) => {
    const [s] = await tx.select().from(seasonStep).where(eq(seasonStep.id, stepId)).for("update");
    if (!s) return refuse(GONE);
    // In the order a parent's save of their answers locks them (./my-questions.ts), so neither waits on the other forever.
    const rows = (await tx.select().from(requirement).where(eq(requirement.stepId, s.id)).orderBy(asc(requirement.id)).for("update")).sort((a, b) => a.position - b.position);
    const recorded = await recordedFor(rows.map((r) => r.id), tx);
    if (recorded > 0) return refuse(`${s.name} can't be removed: ${recorded === 1 ? "a tick or waiver is" : `${recorded} ticks and waivers are`} recorded on its requirements. `
      + `Clear them first on each requirement's progress page, or rename the step and keep it.`);
    // A form that was made for a family to sign is history too (src/lib/forms/removal.ts); one nobody opened is not.
    const held = await formsHolding(rows.map((r) => r.id), tx);
    if (held > 0) return refuse(formsHoldingWords(s.name, held));
    const places = await placesRefusal("step", s.name, rows.map((r) => r.id), tx);
    if (places !== null) return refuse(places);
    // So are the families' answers to a question.
    const answers = (await everyAnswer(rows.filter((r) => r.kind === "question").map((r) => r.id), tx)).length;
    if (answers > 0) return refuse(`${s.name} can't be removed: ${answers === 1 ? "an answer is" : `${answers} answers are`} recorded on its questions. You can rename the step and keep it.`);
    // So is a payment a family started online, whatever became of it.
    const paid = await duesHeld(rows.map((r) => r.id), tx);
    if (paid > 0) return refuse(`${s.name} can't be removed: ${paid === 1 ? "an online payment is" : `${paid} online payments are`} on record for it. You can rename the step and keep it.`);
    // And fundraising credit used on one, put back or not.
    if ((await creditHeld(rows.map((r) => r.id), tx)) > 0) return refuse(`${s.name} can't be removed: fundraising credit was used on its payments. You can rename the step and keep it.`);
    // And a bill made in the books for one, whatever became of it.
    const billed = await billsHeld(rows.map((r) => r.id), tx);
    if (billed > 0) return refuse(`${s.name} can't be removed: ${billed === 1 ? "a bill is" : `${billed} bills are`} on record for its payments. You can rename the step and keep it.`);
    const shifts = await linkedShifts(rows.map((r) => r.id), tx);
    await dropUnopenedForms(rows.map((r) => r.id), tx);
    await tx.delete(seasonStep).where(eq(seasonStep.id, s.id)); // its requirements and their chosen lists go with it
    await writeAudit({ actor: o.actor, action: "season.step.remove", permission: o.permission, targetType: "season_step", targetId: s.id, ip: o.ip,
      before: { ...stepFacts(s), position: s.position, requirements: rows.map((r) => ({ ...requirementFacts(r), ...(shifts.has(r.id) ? { shiftIds: shifts.get(r.id) } : {}) })) } }, tx);
    return { ok: true as const };
  });
}

/* ---- Requirements ---- */

/** `question`: a question's help and choices, and `returnOf`: which lent items come back. Each is had by its own kind, always, and by no other. */
export type RequirementInput = { title: string; required: boolean; amount: number | null; amountUnit: AmountUnit | null; dueOn: string | null; question?: QuestionInput | null; returnOf?: ReturnOf | null };
type CheckedRequirement = Omit<RequirementInput, "question" | "returnOf"> & { question: QuestionSetting | null; returnOf: ReturnOf | null };
export type NewRequirementInput = RequirementInput & { kind: RequirementKind; appliesTo: AppliesTo };

function checkRequirement(kind: RequirementKind, input: RequirementInput, before: QuestionSetting | null): { ok: true; value: CheckedRequirement } | Refused {
  const title = cleanName(input.title, "The requirement", TITLE_MAX);
  if (!title.ok) return title;
  const dueOn = input.dueOn || null;
  if (dueOn !== null && !isCalendarDate(dueOn)) return refuse("Enter the due date as a day on the calendar.");
  if (kind !== "question" && input.question) return refuse("Only a question has choices.");
  const question = kind === "question" ? checkQuestion(input.question ?? { help: null, choices: [] }, before) : null;
  if (question && !question.ok) return question;
  if (kind !== "return" && input.returnOf) return refuse("Only bringing back lent items says what has to come back.");
  if (kind === "return" && !isReturnOf(input.returnOf)) return refuse("Say what has to come back: everything, uniforms or instruments.");
  const returnOf = input.returnOf ?? null;
  if (kind !== "volunteer") {
    if (input.amount !== null || input.amountUnit !== null) return refuse(`Only a volunteering requirement has an amount.`);
    return { ok: true, value: { title: title.value, required: input.required, amount: null, amountUnit: null, dueOn, question: question?.value ?? null, returnOf } };
  }
  if (input.amount === null || !Number.isInteger(input.amount) || input.amount < 1 || input.amount > AMOUNT_MAX) return refuse(`Say how much volunteering: a whole number from 1 to ${AMOUNT_MAX}.`);
  if (input.amountUnit !== "shifts" && input.amountUnit !== "hours") return refuse("Say whether the amount is in shifts or in hours.");
  return { ok: true, value: { title: title.value, required: input.required, amount: input.amount, amountUnit: input.amountUnit, dueOn, question: null, returnOf } };
}

/**
 * Moves a requirement one place earlier or later within its step, the order families and staff read it in. At the end
 * already, nothing changes and nothing is recorded.
 */
export async function moveRequirement(requirementId: string, direction: "earlier" | "later", o: SeasonOp): Promise<Done<{ moved: boolean }>> {
  return db.transaction(async (tx) => {
    const [r] = await tx.select().from(requirement).where(eq(requirement.id, requirementId));
    if (!r) return refuse(GONE);
    await tx.select({ id: seasonStep.id }).from(seasonStep).where(eq(seasonStep.id, r.stepId)).for("update"); // one reorder of a step at a time
    await tx.select({ id: requirement.id }).from(requirement).where(eq(requirement.stepId, r.stepId)).orderBy(asc(requirement.id)).for("update"); // locked as removeStep() does
    const rows = await requirementsOf([r.stepId], tx);
    const from = rows.findIndex((x) => x.id === r.id), to = direction === "earlier" ? from - 1 : from + 1;
    if (from < 0) return refuse(GONE);
    if (to < 0 || to >= rows.length) return { ok: true as const, moved: false };
    const order = rows.map((x) => x.id);
    [order[from], order[to]] = [order[to]!, order[from]!];
    for (const [position, id] of order.entries()) await tx.update(requirement).set({ position, updatedAt: new Date() }).where(eq(requirement.id, id));
    const titles = (ids: string[]) => ids.map((id) => rows.find((x) => x.id === id)!.title);
    await writeAudit({ actor: o.actor, action: "season.requirement.move", permission: o.permission, targetType: "requirement", targetId: r.id, ip: o.ip,
      before: { order: titles(rows.map((x) => x.id)) }, after: { order: titles(order) } }, tx);
    return { ok: true as const, moved: true };
  });
}

const STEP_FULL = `A step can have ${REQUIREMENTS_MAX} requirements at most.`;
/** The place after a held step's last requirement, or null when the step is full. */
async function nextPlace(tx: Tx, stepId: string): Promise<number | null> {
  const rows = await tx.select({ position: requirement.position }).from(requirement).where(eq(requirement.stepId, stepId));
  return rows.length >= REQUIREMENTS_MAX ? null : rows.reduce((max, r) => Math.max(max, r.position), -1) + 1;
}

/**
 * A required payment with its amount by hand, asked of one student alone, at the end of a step of this season: for a
 * lost lent piece (src/lib/lent/lost.ts, which checks everything else). It is made with its one cover row in the caller's
 * transaction, so it is never asked of anyone else, not even for a moment. Answers with the step's name.
 */
export async function addPaymentForStudent(tx: Tx, at: { seasonId: string; stepId: string },
  p: { title: string; owedCents: number; studentId: AppStudentId; lentLoanId: string; countInvoicesFrom: string }, o: SeasonOp): Promise<Done<{ step: string }>> {
  const title = cleanName(p.title, "The payment", TITLE_MAX);
  if (!title.ok) return title;
  const [s] = await tx.select().from(seasonStep).where(and(eq(seasonStep.id, at.stepId), eq(seasonStep.seasonId, at.seasonId))).for("update");
  if (!s) return refuse("That step isn't in the current season any more. Reload the page.");
  const position = await nextPlace(tx, s.id);
  if (position === null) return refuse(STEP_FULL);
  const [made] = await tx.insert(requirement).values({ stepId: s.id, kind: "payment", appliesTo: "student", covers: "chosen", required: true, title: title.value,
    owedCents: p.owedCents, countInvoicesFrom: p.countInvoicesFrom, lentLoanId: p.lentLoanId, position }).returning();
  await tx.insert(requirementCover).values({ requirementId: made!.id, studentId: p.studentId });
  await writeAudit({ actor: o.actor, action: "season.requirement.add", permission: o.permission, targetType: "requirement", targetId: made!.id, ip: o.ip,
    after: { step: s.name, ...requirementFacts(made!), studentId: p.studentId } }, tx);
  return { ok: true, step: s.name };
}

/** A new requirement at the end of a step, asked of everyone until a list is chosen. Only kinds that can be met today (./kinds.ts) can be made. */
export async function addRequirement(stepId: string, input: NewRequirementInput, o: SeasonOp): Promise<Done<{ requirementId: string }>> {
  if (!isAvailableKind(input.kind)) return refuse("Choose a kind of requirement from the list.");
  // While the club doesn't track payments (src/lib/settings/payments.ts), none can be added.
  if (input.kind === "payment" && (await paymentTracking()).kind === "none") return refuse(PAYMENTS_NOT_TRACKED);
  // Nor while its part is coming soon; requirements already saved are untouched.
  if (input.kind === "form" || input.kind === "volunteer" || input.kind === "return") {
    const parts = await partsInUse();
    if (partIsOff(input.kind, parts)) return refuse(input.kind === "form" ? FORMS_COMING_SOON : input.kind === "volunteer" ? VOLUNTEERING_COMING_SOON : LENDING_IS_OFF);
  }
  if (input.appliesTo !== "family" && input.appliesTo !== "student") return refuse("Say whether it is for each family or each student.");
  // A piece is lent to a student, so this kind is asked of each student alone, and not at all where there is none to ask.
  if (input.kind === "return" && input.appliesTo !== "student") return refuse(RETURN_PER_STUDENT);
  if (input.kind === "return" && (await noStudentsToAsk())) return refuse("The portal has no students yet, so there is nobody to ask this of.");
  const checked = checkRequirement(input.kind, input, null);
  if (!checked.ok) return checked;
  // A new payment counts invoices from the day it is made: an older one for the same product was for something else.
  const countInvoicesFrom = input.kind === "payment" ? await clubToday() : null;
  return db.transaction(async (tx) => {
    const [s] = await tx.select().from(seasonStep).where(eq(seasonStep.id, stepId)).for("update");
    if (!s) return refuse(GONE);
    const position = await nextPlace(tx, s.id);
    if (position === null) return refuse(STEP_FULL);
    const [made] = await tx.insert(requirement).values({ stepId: s.id, kind: input.kind, appliesTo: input.appliesTo, ...checked.value, countInvoicesFrom, position }).returning();
    await writeAudit({ actor: o.actor, action: "season.requirement.add", permission: o.permission, targetType: "requirement", targetId: made!.id, ip: o.ip,
      after: { step: s.name, ...requirementFacts(made!) } }, tx);
    return { ok: true as const, requirementId: made!.id };
  });
}

/**
 * A requirement's title, whether it is required, its amount, its due date and, for a question, its help and choices,
 * or, for bringing back lent items, what it asks for: every answer follows that at once, and a waiver stays.
 * Its kind and who it applies to stay as they were made. A choice someone picked can't be taken out: its words can be
 * fixed, which fixes them on every answer. Gives back the question as saved, with each new choice's id.
 */
export async function updateRequirement(requirementId: string, input: RequirementInput, o: SeasonOp): Promise<Done<{ question: QuestionSetting | null }>> {
  return db.transaction(async (tx) => {
    const [r] = await tx.select().from(requirement).where(eq(requirement.id, requirementId)).for("update");
    if (!r) return refuse(GONE);
    const checked = checkRequirement(r.kind, input, r.question);
    if (!checked.ok) return checked;
    if (r.question) {
      const gone = r.question.choices.filter((c) => !checked.value.question?.choices.some((x) => x.id === c.id));
      const answers = gone.length === 0 ? [] : await everyAnswer([r.id], tx);
      const held = gone.flatMap((c) => {
        const n = answers.filter((a) => a.choiceId === c.id).length;
        return n === 0 ? [] : [`${n} ${r.appliesTo === "family" ? (n === 1 ? "family" : "families") : n === 1 ? "student" : "students"} chose ${c.label}. Change ${n === 1 ? "that answer" : "their answers"} first.`];
      });
      if (held.length > 0) return refuse(...held);
    }
    const [after] = await tx.update(requirement).set({ ...checked.value, updatedAt: new Date() }).where(eq(requirement.id, r.id)).returning();
    await writeAudit({ actor: o.actor, action: "season.requirement.update", permission: o.permission, targetType: "requirement", targetId: r.id, ip: o.ip,
      before: requirementFacts(r), after: requirementFacts(after!) }, tx);
    return { ok: true as const, question: after!.question };
  });
}

/** The ids of the groups a requirement is on, in one order. */
const coverGroupsOf = async (requirementId: string, tx: Tx): Promise<string[]> =>
  (await tx.select({ groupId: requirementCoverGroup.groupId }).from(requirementCoverGroup).where(eq(requirementCoverGroup.requirementId, requirementId))).map((g) => g.groupId).sort();

/** A chosen list's entry as its row holds it: exactly one of the two (requirement_cover_one_subject). */
type CoverRow = { familyId: AppFamilyId | null; studentId: AppStudentId | null };
const coverText = (c: CoverRow) => String(c.familyId ?? c.studentId);
const coverOf = (s: SeasonSubject): CoverRow => (s.kind === "family" ? { familyId: s.id, studentId: null } : { familyId: null, studentId: s.id });

/**
 * Who a requirement is asked of: everyone; the students in the groups named (`ids`), or their families; or a list picked
 * from the roster (families for a per-family requirement, students for a per-student one), by the app's own ids. Every
 * id on a list must be on the roster now. Someone already listed who has since left the roster stays listed, so they are
 * covered again if they come back. Every group must be active, or one the requirement is on already: an inactive group
 * keeps the requirements it has and is put on no other. Choosing one of the three clears what another kept, which the
 * audit row holds; nothing recorded for anyone is touched.
 */
export async function setCoverage(requirementId: string, rosterTag: string, covers: Requirement["covers"], ids: readonly string[], o: SeasonOp): Promise<Done> {
  const chosen = [...new Set(ids.map((id) => id.toLowerCase()))];
  if (covers === "chosen" && chosen.length === 0) return refuse("Choose at least one, or ask it of everyone.");
  if (covers === "groups" && chosen.length === 0) return refuse("Tick at least one group, or ask it of everyone.");
  if (chosen.length > COVER_MAX) return refuse("That list is too long.");
  return db.transaction(async (tx) => {
    // Under the roster lock, and against the company the page was shown: the list is checked against the roster it is kept with.
    if (!(await lockRosterAs(tx, rosterTag))) return refuse(await rosterMovedWords(tx));
    const families = covers === "chosen" ? await loadSeasonFamilies() : [];
    const [r] = await tx.select().from(requirement).where(eq(requirement.id, requirementId)).for("update");
    if (!r) return refuse(GONE);
    const before = await tx.select({ familyId: requirementCover.familyId, studentId: requirementCover.studentId }).from(requirementCover).where(eq(requirementCover.requirementId, r.id));
    const groupsBefore = await coverGroupsOf(r.id, tx);
    if (covers === "groups" && !(await groupsStand(tx, chosen, groupsBefore))) return refuse("One of the groups ticked isn't there any more. Reload the page and tick them again.");
    const groupsAfter = covers === "groups" ? [...chosen].sort() : [];
    let after: CoverRow[] = [];
    if (covers === "chosen") {
      const onRoster = new Map(candidatesFor(r.appliesTo, families).map((s) => [String(s.id), s]));
      if (chosen.some((id) => !onRoster.has(id))) return refuse("Someone in that list isn't on the roster any more. Reload the page and choose again.");
      after = [...chosen.map((id) => coverOf(onRoster.get(id)!)), ...before.filter((c) => !onRoster.has(coverText(c)))];
    }
    await tx.delete(requirementCover).where(eq(requirementCover.requirementId, r.id));
    if (after.length) await tx.insert(requirementCover).values(after.map((c) => ({ requirementId: r.id, familyId: c.familyId, studentId: c.studentId })));
    await tx.delete(requirementCoverGroup).where(eq(requirementCoverGroup.requirementId, r.id));
    if (groupsAfter.length) await tx.insert(requirementCoverGroup).values(groupsAfter.map((groupId) => ({ requirementId: r.id, groupId })));
    await tx.update(requirement).set({ covers, updatedAt: new Date() }).where(eq(requirement.id, r.id));
    await writeAudit({ actor: o.actor, action: "season.requirement.cover", permission: o.permission, targetType: "requirement", targetId: r.id, ip: o.ip,
      before: { covers: r.covers, subjectIds: before.map(coverText).sort(), ...(groupsBefore.length ? { groupIds: groupsBefore } : {}) },
      after: { covers, subjectIds: after.map(coverText).sort(), ...(groupsAfter.length ? { groupIds: groupsAfter } : {}) } }, tx);
    return { ok: true as const };
  });
}

/** Removes a requirement. Refused, with the reason, while a tick, a waiver or an answer is recorded against it. */
export async function removeRequirement(requirementId: string, o: SeasonOp): Promise<Done> {
  return db.transaction(async (tx) => {
    const [r] = await tx.select().from(requirement).where(eq(requirement.id, requirementId)).for("update");
    if (!r) return refuse(GONE);
    const recorded = await recordedFor([r.id], tx);
    // A payment's rows are marks by hand, not ticks.
    const what = r.kind === "payment" ? ["a payment mark or waiver is", "payment marks and waivers are"] : ["a tick or waiver is", "ticks and waivers are"];
    if (recorded > 0) return refuse(`${r.title} can't be removed: ${recorded === 1 ? what[0] : `${recorded} ${what[1]}`} recorded against it. `
      + `Clear them first on its progress page, or make it optional so it no longer holds the step open.`);
    const answers = r.kind === "question" ? (await everyAnswer([r.id], tx)).length : 0;
    if (answers > 0) return refuse(`${r.title} can't be removed: ${answerers(answers, r.appliesTo)} answered it. Make it optional so it no longer holds the step open.`);
    const held = await formsHolding([r.id], tx);
    if (held > 0) return refuse(formsHoldingWords(r.title, held));
    const places = await placesRefusal("requirement", r.title, [r.id], tx);
    if (places !== null) return refuse(places);
    const paid = await duesHeld([r.id], tx);
    if (paid > 0) return refuse(`${r.title} can't be removed: ${paid === 1 ? "an online payment is" : `${paid} online payments are`} on record for it. Make it optional so it no longer holds the step open.`);
    if ((await creditHeld([r.id], tx)) > 0) return refuse(`${r.title} can't be removed: fundraising credit was used on it. Make it optional so it no longer holds the step open.`);
    const billed = await billsHeld([r.id], tx);
    if (billed > 0) return refuse(`${r.title} can't be removed: ${billed === 1 ? "a bill is" : `${billed} bills are`} on record for it. Make it optional so it no longer holds the step open.`);
    const shifts = (await linkedShifts([r.id], tx)).get(r.id);
    await dropUnopenedForms([r.id], tx);
    const covered = (await tx.select({ familyId: requirementCover.familyId, studentId: requirementCover.studentId }).from(requirementCover).where(eq(requirementCover.requirementId, r.id))).map(coverText).sort();
    const groupIds = await coverGroupsOf(r.id, tx);
    await tx.delete(requirement).where(eq(requirement.id, r.id)); // its chosen list and its groups' rows go with it
    await writeAudit({ actor: o.actor, action: "season.requirement.remove", permission: o.permission, targetType: "requirement", targetId: r.id, ip: o.ip,
      before: { ...requirementFacts(r), subjectIds: covered, ...(groupIds.length ? { groupIds } : {}), ...(shifts ? { shiftIds: shifts } : {}) } }, tx);
    return { ok: true as const };
  });
}

/** A requirement's settings in a few words, for a list: "Checklist item · Required · Each student". */
export function describeRequirement(r: Pick<Requirement, "kind" | "required" | "appliesTo" | "amount" | "amountUnit" | "returnOf">): string {
  return [KIND_LABELS[r.kind], r.required ? "Required" : "Optional", r.appliesTo === "family" ? "Each family" : "Each student", ...askWords(r)].join(" · ");
}

/** The same without who it is asked of, for a table with a column for that: "Volunteering · Required · 10 hours". */
export function describeRequirementAlone(r: Pick<Requirement, "kind" | "required" | "amount" | "amountUnit" | "returnOf">): string {
  return [KIND_LABELS[r.kind], r.required ? "Required" : "Optional", ...askWords(r)].join(" · ");
}

/** What it asks for, past its kind: an amount of volunteering, or which lent items come back. */
const askWords = (r: Pick<Requirement, "amount" | "amountUnit" | "returnOf">) => (r.returnOf ? [RETURN_LABELS[r.returnOf]] : amountWords(r));
const amountWords = (r: Pick<Requirement, "amount" | "amountUnit">) =>
  (r.amount !== null && r.amountUnit ? [`${r.amount} ${r.amount === 1 ? r.amountUnit.replace(/s$/, "") : r.amountUnit}`] : []);
