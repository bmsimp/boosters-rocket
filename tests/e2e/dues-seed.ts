import type postgres from "postgres";

/**
 * The dues payments scripts/seed-e2e.ts seeds, with fixed ids so the specs can open them: a part the Quetzalcoatl family
 * paid online, and one of the Rivera family's, whose id and amount that family must never see (OTHER_FAMILIES,
 * tests/e2e/parent-session.spec.ts). Both are of the season's Band fee, which QuickBooks meets in this seed: a part paid
 * online changes nothing of how it reads. No service takes dues here, so /season/pay is Not found.
 */
export const E2E_DUES = {
  own: "d0e50000-0000-4000-8000-0000000000a1",
  other: "d0e50000-0000-4000-8000-0000000000a2",
  /** What the Rivera family paid. */
  otherPaid: "$43.21",
} as const;

export async function storeDues(tx: postgres.TransactionSql, o: { requirementId: string; zeldaId: string; anaId: string; familyOf: (c: string) => Promise<string> }): Promise<void> {
  for (const [id, customer, parentId, cents] of [[E2E_DUES.own, "E2E-FAMILY", o.zeldaId, 5000], [E2E_DUES.other, "E2E-10", o.anaId, 4321]] as const) {
    const family = await o.familyOf(customer);
    await tx`INSERT INTO dues_payment (id, family_id, started_by, dues_cents, total_cents, plugin, provider_ref, state, taken_cents, paid_at)
      VALUES (${id}, ${family}, ${parentId}, ${cents}, ${cents}, 'square', ${`e2e-dues-${id.slice(-2)}`}, 'paid', ${cents}, now() - interval '1 day')`;
    await tx`INSERT INTO dues_payment_line (payment_id, requirement_id, family_id, title, cents, underway, position) VALUES (${id}, ${o.requirementId}, ${family}, 'Band fee', ${cents}, false, 0)`;
  }
}
