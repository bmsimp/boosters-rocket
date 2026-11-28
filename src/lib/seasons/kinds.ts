/**
 * How each kind of requirement is met (v1 spec §10.2): one entry per kind, and the only place that knows. All four are
 * built: checklist items (a staff tick), forms (Documenso), payments (invoices carrying an item) and volunteering
 * (confirmed credit: check-ins and what staff credit, spent by allocateCredit() in src/lib/volunteer/allocation.ts).
 * A kind whose entry is null can't be created by staff.
 */
import type { RequirementKind } from "@/lib/db/schema";
import { volunteerStanding } from "@/lib/volunteer/rules";
import { signedUpAmounts } from "@/lib/volunteer/signed-up";
import { confirmedAmounts } from "@/lib/volunteer/credit";
import { outsideCredit, withOutside } from "@/lib/volunteer/bought";
import { formRule } from "@/lib/forms/kind";
import { accountingOn } from "@/plugins";
import type { Requirement, RequirementFields, Standing, SubjectId, SubjectsAsked } from "./progress";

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
 * from figures within freshSeconds), "all" or "none" on a staff page (src/lib/money/payment-standings.ts).
 */
export type AmountsShown = "fresh" | "all" | "none";

/**
 * Who is looking, as far as the words depend on it. `amounts`: whether a payment's words say how much is left to pay
 * (src/lib/money/payment-standings.ts). `parentId`: the signed-in guardian on a parent's page, so a form a guardian
 * still has to sign reads "Not signed yet" to them while it waits for nobody else; null for staff.
 */
export type Viewing = { amounts: AmountsShown; parentId: string | null };

type RuleBase = {
  /** How a requirement stands for a family or student with nothing to show for it yet. */
  nothingYet(requirement: RequirementFields): Standing;
  /** For a kind whose "nothing yet" depends on what is on now (a payment: the books): read once per judging, in place of `nothingYet`. */
  nothingYetNow?(): Promise<(requirement: RequirementFields) => Standing>;
  /** True when staff meet it by hand, with a tick (requirement_progress.met_at). */
  ticked: boolean;
};

/**
 * A kind's rule, asked by the app's own ids: since stage 2 of the app-owned families spec every kind's records, and the
 * season's, name the app's families and students. Payments read figures kept by the app's family, but whose invoices
 * are whose is still the roster's tree of customers: their rule turns the records into customers itself
 * (src/lib/money/payment-standings.ts).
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

/** Payments (stage 5's slice P5): met by the books of the accounting plugin that is on (`seasons.paymentSource`). */
const payment: AppKindRule = {
  standings: async ({ requirements, asked, viewing }) => {
    const source = (await accountingOn())?.slots["seasons.paymentSource"];
    return source ? source.standings({ requirements, asked, viewing }) : new Map();
  },
  nothingYet: () => ({ met: false, words: "Not paid yet" }),
  nothingYetNow: async () => {
    const source = (await accountingOn())?.slots["seasons.paymentSource"];
    return source ? source.nothingYet() : () => ({ met: false, words: "Not paid yet" });
  },
  ticked: false,
};

/**
 * Volunteering (§11): met when confirmed credit reaches the amount, in shifts or hours as the requirement counts. The
 * shifts a requirement can count toward are listed in volunteer_shift_requirement, so it needs no column of its own.
 * Credit comes from check-ins and from staff (src/lib/volunteer/credit.ts), spent on the family's requirements by one
 * rule (src/lib/volunteer/allocation.ts); a place already credited no longer counts as "signed up for". A buy-out
 * (§11.5, src/lib/buyouts/) meets it too once its invoice is paid in the stored figures: "Buy-out being set up" while
 * the invoice is made, "Buy-out invoiced" until it is paid, then "Paid instead" (withBuyout() in
 * src/lib/buyouts/rules.ts). Credit counts as before alongside it. Nothing is ticked by hand: staff correct credit instead.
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

/** Each kind's rule, each asked by the app's own ids. */
export const KIND_RULES: Record<RequirementKind, AppKindRule | null> = {
  checklist,
  form: formRule,  // met when Documenso says the document is completed by the required guardians (§9; src/lib/forms/kind.ts)
  payment,
  volunteer,
};

/** What staff call each kind. */
export const KIND_LABELS: Record<RequirementKind, string> = { checklist: "Checklist item", form: "Form", payment: "Payment", volunteer: "Volunteering" };

/** Every kind, in the order staff are offered them. */
export const REQUIREMENT_KINDS = Object.keys(KIND_RULES) as RequirementKind[];
/** The kinds staff can create today: those whose rule exists. */
export const availableKinds = (): RequirementKind[] => REQUIREMENT_KINDS.filter((k) => KIND_RULES[k] !== null);
export const isAvailableKind = (kind: unknown): kind is RequirementKind => typeof kind === "string" && (availableKinds() as string[]).includes(kind);

/** A requirement whose kind has no rule can't be met yet: it reads as still to do. */
export const NO_RULE_YET: Standing = { met: false, words: "Not done yet" };
