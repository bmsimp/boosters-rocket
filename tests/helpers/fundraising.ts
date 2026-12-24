import { db } from "@/lib/db/client";
import { fundraiser, fundraisingCredit, fundraisingUse, requirement, setting } from "@/lib/db/schema";
import type { AppFamilyId, AppStudentId } from "@/lib/families/ids";
import { FUNDRAISING_SETTING } from "@/lib/fundraising/setting";
import { recordOfCustomer } from "./app-records";
import { askGroups } from "./groups";

/** The club's choice, written as an Admin's save leaves it. A test's club starts with nothing stored, which is Off. */
export async function fundraisingCreditSet(way: "off" | "equal" | "family"): Promise<void> {
  await db.insert(setting).values({ key: FUNDRAISING_SETTING, value: { way } }).onConflictDoUpdate({ target: setting.key, set: { value: { way } } });
}

export async function seedFundraiser(o: { name: string; raisedCents: number; by: string; heldOn?: string }): Promise<string> {
  const [f] = await db.insert(fundraiser).values({ name: o.name, raisedCents: o.raisedCents, heldOn: o.heldOn ?? "2026-09-12", addedBy: o.by }).returning({ id: fundraiser.id });
  return f!.id;
}

export async function seedCredit(o: { fundraiserId: string; familyId: AppFamilyId; studentId?: AppStudentId; cents: number; by: string }): Promise<string> {
  const [c] = await db.insert(fundraisingCredit).values({ fundraiserId: o.fundraiserId, familyId: o.familyId, studentId: o.studentId ?? null, cents: o.cents, givenBy: o.by }).returning({ id: fundraisingCredit.id });
  return c!.id;
}

/** Credit used on a payment, for a student when one is named and for the family otherwise. */
export async function seedUse(o: { familyId: AppFamilyId; requirementId: string; studentId?: AppStudentId; cents: number; by: string }): Promise<string> {
  const [u] = await db.insert(fundraisingUse).values({ familyId: o.familyId, requirementId: o.requirementId, ...(o.studentId ? { forStudentId: o.studentId } : { forFamilyId: o.familyId }), cents: o.cents, state: "used", usedBy: o.by }).returning({ id: fundraisingUse.id });
  return u!.id;
}

/** This family's credit for seedTwoFamilies(): the payment some of it came off, and what its Season page says of both. */
export type FamilyCredit = { requirementId: string; useId: string; creditId: string; title: string; markers: string[]; staffOnly: string[]; page: string[] };
type CreditFamily = { familyId: AppFamilyId; groupId: string; student: { qboId: string } };

/**
 * Fundraising credit for family A and family B: a fundraiser of each family's own, whose name and total are for staff
 * alone, a share of it, and part of that used on a payment asked of the family's own group. The payment's title, every
 * id and every amount are that family's alone. Optional and in the last step, so it holds no step open.
 */
export async function seedTwoFamilyFundraising(stepId: string, staffId: string, a: CreditFamily, b: CreditFamily): Promise<{ a: FamilyCredit; b: FamilyCredit }> {
  await fundraisingCreditSet("equal");
  const one = async (f: CreditFamily, fee: string, sale: string, c: { raised: [number, string]; owed: number; credit: number; used: [number, string]; left: string; balance: string }): Promise<FamilyCredit> => {
    const [r] = await db.insert(requirement).values({ stepId, kind: "payment", title: fee, required: false, appliesTo: "student", owedCents: c.owed, position: 92 }).returning({ id: requirement.id });
    await askGroups(r!.id, [f.groupId]);
    const studentId = await recordOfCustomer(f.student.qboId, "student");
    const fundraiserId = await seedFundraiser({ name: sale, raisedCents: c.raised[0], by: staffId });
    const creditId = await seedCredit({ fundraiserId, familyId: f.familyId, studentId, cents: c.credit, by: staffId });
    const useId = await seedUse({ familyId: f.familyId, requirementId: r!.id, studentId, cents: c.used[0], by: staffId });
    return { requirementId: r!.id, useId, creditId, title: fee, markers: [fee, r!.id, useId, creditId, fundraiserId, sale, c.used[1], c.left, c.balance], staffOnly: [sale, c.raised[1], fundraiserId, creditId, useId],
      page: [`Your family has ${c.balance} of fundraising credit. The club puts it toward your dues.`, `Fundraising credit: ${c.used[1]} off.`, `${c.left} left of`] };
  };
  return {
    a: await one(a, "Quillfeather plume cleaning QA95", "Quillfeather citrus sale QA96", { raised: [772_211, "$7,722.11"], owed: 5531, credit: 8484, used: [2023, "$20.23"], left: "$35.08", balance: "$64.61" }),
    b: await one(b, "Wrenhallow glove order QB97", "Wrenhallow poinsettia sale QB98", { raised: [883_322, "$8,833.22"], owed: 6647, credit: 9393, used: [3037, "$30.37"], left: "$36.10", balance: "$63.56" }),
  };
}
