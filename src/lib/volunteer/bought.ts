// What outside sources say of volunteer requirements, as volunteering reads it (stage 5's slice P5,
// docs/superpowers/specs/2026-11-28-accounting-plugin-design.md, section 3, "Slots"): every installed plugin that fills
// `volunteer.creditSources`, on or not (for QuickBooks, its buy-outs: while it is off, only those already paid, read
// from its stored figures with no call to the books). The volunteer rule (src/lib/seasons/kinds.ts) and the spending
// of credit (./credit.ts) ask here by the app's own families and students, and the answer is keyed as the caller keys
// its own (pairKey or slotKey). It reads only the families and students it is asked about (or everyone, for staff), so
// parent code may import it (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts).
import "server-only";
import type { Tx } from "@/lib/db/client";
import { accountingOn, INSTALLED } from "@/plugins";
import type { OutsideCredit } from "@/plugins/types";
import type { RequirementFields, Standing, SubjectId, SubjectsAsked } from "@/lib/seasons/progress";

/** What outside sources say of these requirements, for these families and students (`asked`; null is everyone, for staff), keyed by `key(requirementId, record)`. */
export async function outsideCredit(requirements: readonly Pick<RequirementFields, "id">[], asked: SubjectsAsked | null,
  key: (requirementId: string, subject: SubjectId) => string, tx?: Tx): Promise<Map<string, OutsideCredit>> {
  const out = new Map<string, OutsideCredit>();
  if (requirements.length === 0) return out;
  const on = await accountingOn(tx);
  for (const p of INSTALLED) {
    const source = p.slots["volunteer.creditSources"];
    if (!source) continue;
    for (const [k, v] of await source.bought(requirements.map((r) => r.id), asked, key, { on: on?.key === p.key, tx })) out.set(k, v);
  }
  return out;
}

/** A volunteer requirement's standing with what an outside source says: credit that has met it reads as credit says. */
export const withOutside = (credit: Standing, outside: OutsideCredit | null): Standing => (credit.met || !outside ? credit : outside.standing);
