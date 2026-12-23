import type postgres from "postgres";

/**
 * The dues payments scripts/seed-e2e.ts seeds, with fixed ids so the specs can open them: one the Quetzalcoatl family
 * paid online and the club refunded, and a part of the Rivera family's, whose id and amount that family must never
 * see (OTHER_FAMILIES, tests/e2e/parent-session.spec.ts). Both are of the season's Band fee, which QuickBooks meets
 * in this seed; refunded, that family's counts for nothing either when a spec has payments tracked by hand
 * (screenshots.spec.ts). No service takes dues here, so /season/pay is Not found.
 */
export const E2E_DUES = {
  own: "d0e50000-0000-4000-8000-0000000000a1",
  other: "d0e50000-0000-4000-8000-0000000000a2",
  /** What the Rivera family paid. */
  otherPaid: "$43.21",
} as const;

export async function storeDues(tx: postgres.TransactionSql, o: { requirementId: string; zeldaId: string; anaId: string; familyOf: (c: string) => Promise<string> }): Promise<void> {
  for (const [id, customer, parentId, cents, back] of [[E2E_DUES.own, "E2E-FAMILY", o.zeldaId, 5000, 5000], [E2E_DUES.other, "E2E-10", o.anaId, 4321, 0]] as const) {
    const family = await o.familyOf(customer);
    await tx`INSERT INTO dues_payment (id, family_id, started_by, dues_cents, total_cents, plugin, provider_ref, state, taken_cents, refunded_cents, paid_at, closed_at)
      VALUES (${id}, ${family}, ${parentId}, ${cents}, ${cents}, 'square', ${`e2e-dues-${id.slice(-2)}`}, ${back ? "refunded" : "paid"}, ${cents}, ${back}, now() - interval '1 day', ${back ? new Date() : null})`;
    await tx`INSERT INTO dues_payment_line (payment_id, requirement_id, family_id, title, cents, refunded_cents, underway, position) VALUES (${id}, ${o.requirementId}, ${family}, 'Band fee', ${cents}, ${back}, false, 0)`;
  }
}
