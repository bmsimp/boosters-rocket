// Privacy: the session family's own fundraising credit, and nothing of any other's
// (docs/superpowers/specs/2026-12-22-fundraising-credit-design.md, section 3). The family is the session's
// (ctx.familyId). It answers one figure: never which fundraiser it came from, what was raised, or who gave it. Parent
// code (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts): it imports no staff-only module.
import "server-only";
import type { AppFamilyId } from "@/lib/families/ids";
import { paymentTracking } from "@/lib/settings/payments";
import { creditBalances } from "./standings";

/** What the family has left, in cents, for Season; 0 while payments aren't tracked by hand, when none of it can be used. */
export async function myFundraisingCredit(familyId: AppFamilyId): Promise<number> {
  if ((await paymentTracking()).kind !== "byHand") return 0;
  return (await creditBalances([familyId])).get(familyId) ?? 0;
}
