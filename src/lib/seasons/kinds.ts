/**
 * How each kind of requirement is met (v1 spec §10.2): one entry per kind, and the only place that knows. All six are
 * built: checklist items (a staff tick), forms (signed in the portal or in Documenso), payments (the books, or marks by hand), questions (an answer:
 * docs/superpowers/specs/2026-12-22-questions-for-families-design.md), bringing back lent items (the loans still open) and volunteering
 * (confirmed credit: check-ins and what staff credit, spent by allocateCredit() in src/lib/volunteer/allocation.ts).
 * A kind whose entry is null can't be created by staff.
 */
import type { RequirementKind } from "@/lib/db/schema";
import { volunteerStanding } from "@/lib/volunteer/rules";
import { signedUpAmounts } from "@/lib/volunteer/signed-up";
import { confirmedAmounts } from "@/lib/volunteer/credit";
import { outsideCredit, withOutside } from "@/lib/volunteer/bought";
import { formRule } from "@/lib/forms/kind";
import { NOT_TRACKED_WORDS, paymentTracking } from "@/lib/settings/payments";
import { clubToday } from "@/lib/settings/club";
import { paidOnline } from "@/lib/dues/standings";
import { creditUsed } from "@/lib/fundraising/standings";
import { outCounts } from "@/lib/lent/out-counts";
import { returnStanding } from "@/lib/lent/return-rules";
import { partInUse } from "@/lib/settings/parts";
import { answeredStandings } from "./answers";
import { markedStandings, owedStanding, partStanding } from "./by-hand";
import type { Requirement, RequirementFields, Standing, SubjectId, SubjectsAsked } from "./progress";
import { unanswered } from "./question";

/** What `requirement_progress` holds for one requirement and one family or student, by the app's own id. */
export type Recorded = {
  requirementId: string; subjectId: SubjectId;
  metAt: Date | null; metBy: string | null;
  waivedAt: Date | null; waivedBy: string | null; waivedReason: string | null;
};

/** The key of one requirement for one family or student, by the app's own id. */
export const pairKey = (requirementId: string, subject: SubjectId) => `${requirementId}|${String(subject)}`;

/**
 * Whether a payment's words may say how much is left to pay from the books' figures: "fresh" on a parent's page (only
 * from figures within freshSeconds), "all" or "none" on a staff page (src/plugins/quickbooks/money/payment-standings.ts).
 */
export type AmountsShown = "fresh" | "all" | "none";

/**
 * Who is looking, as far as the words depend on it. `amounts`: whether a payment's words say how much is left to pay
 * (src/plugins/quickbooks/money/payment-standings.ts). `parentId`: the signed-in guardian on a parent's page, so a form a guardian
 * still has to sign reads "Not signed yet" to them while it waits for nobody else; null for staff.
 */
export type Viewing = { amounts: AmountsShown; parentId: string | null };

type RuleBase = {
  /** How a requirement stands for a family or student with nothing to show for it yet. */
  nothingYet(requirement: RequirementFields): Standing;
  /**
   * For a kind whose "nothing yet" depends on the club's settings now (a payment: the books, by hand, or not tracked):
   * read once per judging, in place of `nothingYet`.
   */
  nothingYetNow?(): Promise<(requirement: RequirementFields) => Standing>;
  /** True when staff meet it by hand, with a tick (requirement_progress.met_at). */
  ticked: boolean;
};

/**
 * A kind's rule, asked by the app's own ids: since stage 2 of the app-owned families spec every kind's records, and the
 * season's, name the app's families and students. Payments read figures kept by the app's family, but whose invoices
 * are whose is still the roster's tree of customers: their rule turns the records into customers itself
 * (src/plugins/quickbooks/money/payment-standings.ts).
 */
export type AppKindRule = RuleBase & {
  /**
   * How things stand for these requirements (all of this kind) and these families and students (`asked`; null when
   * staff ask about everyone), keyed by pairKey(). `recorded` is what requirement_progress holds for them; a kind
   * judged from its own records (invoices, signatures) reads those here instead. A pair left out stands as
   * `nothingYet`. `viewing` is who is looking.
   */
  standings(ask: { requirements: readonly Requirement[]; asked: SubjectsAsked | null; recorded: readonly Recorded[]; viewing: Viewing }): Promise<Map<string, Standing>>;
};

const checklist: AppKindRule = {
  // Met when staff have ticked it off for the family or student: a tick is the season's own record of the app's own record.
  standings: async ({ recorded }) => new Map(recorded.filter((r) => r.metAt !== null).map((r) => [pairKey(r.requirementId, r.subjectId), { met: true, words: "Done" }])),
  nothingYet: () => ({ met: false, words: "Not done yet" }),
  ticked: true,
};

/**
 * Payments (stage 5's slices P5 and P5b, docs/superpowers/specs/2026-11-28-accounting-plugin-design.md, section 2a).
 * With an accounting system on, met by its books (the plugin's `seasons.paymentSource`: for QuickBooks, invoices
 * carrying the requirement's product or service, none still open); with none, by staff marking a family or student
 * paid (./by-hand.ts); while the club doesn't track payments, never, and then it counts neither for nor against a step
 * (trackedOnly() makes it optional) and parents don't see it (loadFamilyStanding()). A mark made by hand counts with the
 * books on too: a payment the club recorded stays recorded. What families paid online (src/lib/dues/standings.ts) and the
 * fundraising credit used on it (src/lib/fundraising/standings.ts) count beside the marks: by hand, it is met once the
 * two reach the amount owed, and reads what is left before (partStanding()); with the books on, one covered in full stays
 * paid, as a mark does, and a part is left to the books' words. In the words a parent reads ("fresh": their pages and
 * the reminders), a part that came from a student's earlier family is never told: only what is owed now.
 */
const payment: AppKindRule = {
  standings: async ({ requirements, asked, recorded, viewing }) => {
    const how = await paymentTracking();
    if (how.kind === "none") return new Map();
    const standings = how.kind === "books" ? await how.source.standings({ requirements, asked, viewing }) : new Map<string, Standing>();
    const ids = requirements.map((r) => r.id), paid = await paidOnline(ids, asked), credit = await creditUsed(ids, asked);
    for (const r of requirements) for (const key of new Set([...paid.keys(), ...credit.keys()])) {
      const standing = key.startsWith(`${r.id}|`) ? partStanding(r, { paid: paid.get(key), credit: credit.get(key) }, viewing.amounts === "fresh" ? "parent" : "staff") : null;
      if (standing && (standing.met || how.kind === "byHand")) standings.set(key, standing);
    }
    for (const [key, standing] of markedStandings(recorded)) standings.set(key, standing);
    return standings;
  },
  nothingYet: owedStanding,
  nothingYetNow: async () => {
    const how = await paymentTracking();
    return how.kind === "books" ? how.source.nothingYet() : how.kind === "byHand" ? owedStanding : () => ({ met: false, words: NOT_TRACKED_WORDS });
  },
  ticked: false,
};

/**
 * Which of these kinds the club doesn't count now: a payment while it doesn't track payments, and bringing back lent
 * items while lending is off. A parent never sees one, and it counts toward no step.
 */
export async function uncountedKinds(kinds: readonly RequirementKind[]): Promise<ReadonlySet<RequirementKind>> {
  const off = new Set<RequirementKind>();
  if (kinds.includes("payment") && (await paymentTracking()).kind === "none") off.add("payment");
  if (kinds.includes("return") && !(await partInUse("lending"))) off.add("return");
  return off;
}

/**
 * These requirements as the club tracks them now: one of a kind it doesn't count (uncountedKinds()) is optional, so it
 * holds no step open and counts toward none, whatever it was set to. The others are as they are.
 */
export async function trackedOnly<R extends RequirementFields>(requirements: readonly R[]): Promise<R[]> {
  const off = await uncountedKinds(requirements.map((r) => r.kind));
  return requirements.map((r) => (off.has(r.kind) ? { ...r, required: false } : r));
}

/**
 * Volunteering (§11): met when confirmed credit reaches the amount, in shifts or hours as the requirement counts. The
 * shifts a requirement can count toward are listed in volunteer_shift_requirement, so it needs no column of its own.
 * Credit comes from check-ins and from staff (src/lib/volunteer/credit.ts), spent on the family's requirements by one
 * rule (src/lib/volunteer/allocation.ts); a place already credited no longer counts as "signed up for". An outside
 * source (a plugin's `volunteer.creditSources`: for QuickBooks a buy-out, §11.5) meets it too once it is settled:
 * "Buy-out being set up" while the invoice is made, "Buy-out invoiced" until it is paid, then "Paid instead"; with
 * accounting off, only a buy-out already paid in the stored figures (src/lib/volunteer/bought.ts). Credit counts as
 * before alongside it. Nothing is ticked by hand: staff correct credit instead.
 */
const volunteer: AppKindRule = {
  standings: async ({ requirements, asked }) => {
    const [signedUp, confirmed, bought] = await Promise.all([signedUpAmounts(requirements, asked, pairKey), confirmedAmounts(requirements, asked, pairKey),
      outsideCredit(requirements, asked, pairKey)]);
    const standings = new Map<string, Standing>();
    for (const key of new Set([...signedUp.keys(), ...confirmed.keys(), ...bought.keys()])) {
      const r = requirements.find((x) => key.startsWith(`${x.id}|`));
      if (r) standings.set(key, withOutside(volunteerStanding(r, { confirmed: confirmed.get(key) ?? 0, signedUp: signedUp.get(key) ?? 0 }), bought.get(key) ?? null));
    }
    return standings;
  },
  nothingYet: (r) => volunteerStanding(r, { confirmed: 0, signedUp: 0 }),
  ticked: false,
};

/**
 * A question with set choices: met when an answer stands, whoever gave it (./answers.ts). Without one it reads "Not
 * answered yet", and "Not answered" once its due date has passed, when a parent can no longer answer it.
 */
const question: AppKindRule = {
  standings: ({ requirements, asked }) => answeredStandings(requirements.map((r) => r.id), asked),
  nothingYet: () => ({ met: false, words: "Not answered yet" }),
  nothingYetNow: async () => {
    const today = await clubToday();
    return (r) => unanswered(r.dueOn, today);
  },
  ticked: false,
};

/** What staff read of a requirement to bring lent items back while lending is off. */
export const LENDING_OFF_WORDS = "Lending is off, so families don't see this.";

/**
 * Bringing back lent items (docs/superpowers/specs/2026-12-22-lent-items-design.md, section 4): met while the student
 * has nothing out of the sort it asks for, returned or never lent. Read from the open loans as they are now, a past
 * season's too, and nobody ticks it. While lending is off it is never met, and counts toward nothing (trackedOnly()).
 */
const bringBack: AppKindRule = {
  standings: async ({ requirements, asked }) => {
    if (!(await partInUse("lending"))) return new Map();
    const out = await outCounts(asked?.students ?? null), standings = new Map<string, Standing>();
    for (const r of requirements) for (const [student, counts] of out) standings.set(`${r.id}|${student}`, returnStanding(r.returnOf ?? "everything", counts));
    return standings;
  },
  nothingYet: (r) => returnStanding(r.returnOf ?? "everything", undefined),
  nothingYetNow: async () => ((await partInUse("lending")) ? (r) => returnStanding(r.returnOf ?? "everything", undefined) : () => ({ met: false, words: LENDING_OFF_WORDS })),
  ticked: false,
};

/** Each kind's rule, each asked by the app's own ids. */
export const KIND_RULES: Record<RequirementKind, AppKindRule | null> = {
  checklist,
  form: formRule,  // met when the required guardians have signed, in the portal or in Documenso (§9; src/lib/forms/kind.ts)
  payment,
  volunteer,
  question,
  return: bringBack,
};

/** What staff call each kind. */
export const KIND_LABELS: Record<RequirementKind, string> = { checklist: "Checklist item", form: "Form", payment: "Payment", volunteer: "Volunteering", question: "Question", return: "Bring back lent items" };

/** Every kind, in the order staff are offered them. */
export const REQUIREMENT_KINDS = Object.keys(KIND_RULES) as RequirementKind[];
/** The kinds staff can create today: those whose rule exists. */
export const availableKinds = (): RequirementKind[] => REQUIREMENT_KINDS.filter((k) => KIND_RULES[k] !== null);
export const isAvailableKind = (kind: unknown): kind is RequirementKind => typeof kind === "string" && (availableKinds() as string[]).includes(kind);

/** A requirement whose kind has no rule can't be met yet: it reads as still to do. */
export const NO_RULE_YET: Standing = { met: false, words: "Not done yet" };
