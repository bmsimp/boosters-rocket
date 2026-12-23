import type postgres from "postgres";

/**
 * Fundraising credit in the browser seed (scripts/seed-e2e.ts; docs/agents/fundraising.md), with fixed ids so the specs
 * can open each page: a fundraiser whose shares were given to three families, some of the Riveras' used on the Band
 * fee, and one with no shares yet. The seed keeps its books in QuickBooks, so no family's Season says its balance; a
 * spec that tracks payments by hand sees it. The Quetzalcoatl family must never read the fundraiser's name, nor what
 * the Riveras used or have left (OTHER_FAMILIES, tests/e2e/parent-session.spec.ts).
 */
export const E2E_FUNDRAISING = {
  given: "f0c40000-0000-4000-8000-0000000000a1",
  notGiven: "f0c40000-0000-4000-8000-0000000000a2",
  givenName: "Marigold flower sale",
  notGivenName: "Snowcap car wash",
  /** What came off the Rivera family's Band fee, and what it has left of its $100.00. */
  otherUse: "f0c40000-0000-4000-8000-0000000000b1",
  otherUsed: "$17.29",
  otherLeft: "$82.71",
} as const;

export async function storeFundraising(tx: postgres.TransactionSql, o: { requirementId: string; staffId: string; familyOf: (c: string) => Promise<string> }): Promise<void> {
  const f = E2E_FUNDRAISING;
  await tx`INSERT INTO setting (key, value) VALUES ('fundraising.credit', ${tx.json({ way: "equal" })}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
  await tx`INSERT INTO fundraiser (id, name, held_on, raised_cents, added_by) VALUES
    (${f.given}, ${f.givenName}, current_date - 40, 123456, ${o.staffId}), (${f.notGiven}, ${f.notGivenName}, current_date - 6, 98765, ${o.staffId})`;
  for (const customer of ["E2E-FAMILY", "E2E-10", "E2E-40"]) {
    await tx`INSERT INTO fundraising_credit (fundraiser_id, family_id, cents, given_by) VALUES (${f.given}, ${await o.familyOf(customer)}, 10000, ${o.staffId})`;
  }
  const rivera = await o.familyOf("E2E-10");
  await tx`INSERT INTO fundraising_use (id, family_id, requirement_id, for_family_id, cents, state, used_by) VALUES (${f.otherUse}, ${rivera}, ${o.requirementId}, ${rivera}, 1729, 'used', ${o.staffId})`;
}
