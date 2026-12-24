import type postgres from "postgres";

/**
 * What the club lends in the browser seed (scripts/seed-e2e.ts; docs/agents/lent-items.md), with fixed ids so the specs
 * can open each page: 24 marching jackets, some lent (one late), one set aside and one lost (107, by the student who has 101); 101 with three loans before
 * this one, of students of two families, one of them lost and found; a trombone lent to the
 * second family's Wolfgang alone, whose name and note Zelda's Quetzalcoatl family must never see (OTHER_FAMILIES,
 * tests/e2e/parent-session.spec.ts); the school's tuba, lent to Zelda's Yaretzi; an item with no pieces yet, and a retired one.
 */
export const E2E_LENT = {
  jacket: "1e470000-0000-4000-8000-0000000000a1",
  trombone: "1e470000-0000-4000-8000-0000000000a2",
  plume: "1e470000-0000-4000-8000-0000000000a3",
  oldShako: "1e470000-0000-4000-8000-0000000000a4",
  tuba: "1e470000-0000-4000-8000-0000000000a5",
  /** Jacket 105, set aside for repair; 106, ready; 102, lent and late. */
  setAside: "1e470000-0000-4000-8000-000000000105",
  ready: "1e470000-0000-4000-8000-000000000106",
  late: "1e470000-0000-4000-8000-000000000102",
  /** Jacket 101, lent now and three times before. */
  hadBefore: "1e470000-0000-4000-8000-000000000101",
  /** Jacket 107, lost, with the loan that ended so. */
  lost: "1e470000-0000-4000-8000-000000000107",
  secondsTrombone: "1e470000-0000-4000-8000-0000000000b1",
  /** The tuba Zelda's Yaretzi has, back in 20 days: her family's own. */
  ownTuba: "1e470000-0000-4000-8000-0000000000b2",
  tromboneName: "Zephyr trombone",
  tromboneNote: "Slide sticks past sixth position",
} as const;

export async function storeLent(tx: postgres.TransactionSql, staffId: string, studentOf: (customer: string) => Promise<string>): Promise<void> {
  const l = E2E_LENT;
  await tx`INSERT INTO lent_item (id, name, sort, belongs_to, replacement_cents, active) VALUES
    (${l.jacket}, 'Marching jacket', 'uniform', 'club', 18500, true), (${l.trombone}, ${l.tromboneName}, 'instrument', 'school', 142500, true),
    (${l.plume}, 'Plume', 'uniform', 'club', null, true), (${l.oldShako}, 'Shako, old style', 'uniform', 'club', null, false),
    (${l.tuba}, 'Tuba', 'instrument', 'school', 389900, true)`;
  for (let n = 101; n <= 124; n++) {
    await tx`INSERT INTO lent_piece (id, item_id, number, size, staff_note, state) VALUES (${`1e470000-0000-4000-8000-000000000${n}`}, ${l.jacket}, ${String(n)},
      ${n <= 108 ? "S" : n <= 116 ? "M" : "L"}, ${n === 105 ? "Left cuff is torn, at the tailor's" : null}, ${n === 105 ? "set_aside" : n === 107 ? "lost" : "ready"})`;
  }
  await tx`INSERT INTO lent_piece (id, item_id, number, serial_number, staff_note) VALUES (${l.secondsTrombone}, ${l.trombone}, 'T-7', 'YSL-354 208811', ${l.tromboneNote}),
    (${l.ownTuba}, ${l.tuba}, '3', 'YBB-201 118402', 'Second valve is slow')`;
  await tx`INSERT INTO lent_loan (piece_id, student_id, lent_on, back_by, lent_by) VALUES
    (${l.hadBefore}, ${await studentOf("E2E-S1")}, current_date - 90, current_date + 120, ${staffId}),
    (${l.late}, ${await studentOf("E2E-S1")}, current_date - 90, current_date - 14, ${staffId}),
    (${l.secondsTrombone}, ${await studentOf("E2E-S3")}, current_date - 60, current_date + 21, ${staffId}),
    (${l.ownTuba}, ${await studentOf("E2E-S2")}, current_date - 60, current_date + 20, ${staffId})`;
  await tx`INSERT INTO lent_loan (piece_id, student_id, lent_on, lent_by, ended_on, ended_how, ended_by) VALUES
    (${l.lost}, ${await studentOf("E2E-S1")}, current_date - 90, ${staffId}, current_date - 10, 'lost', ${staffId})`;
  // Dated when they happened, to the moment too: Take back's Just taken back lists what this person ended in the last day.
  for (const [customer, lent, ended, how] of [["E2E-S3", 1100, 860, "returned"], ["E2E-S2", 800, 700, "lost"], ["E2E-S3", 460, 240, "returned"]] as const) {
    await tx`INSERT INTO lent_loan (piece_id, student_id, lent_on, lent_by, ended_on, ended_how, ended_by, created_at, updated_at) VALUES
      (${l.hadBefore}, ${await studentOf(customer)}, current_date - ${lent}::int, ${staffId}, current_date - ${ended}::int, ${how}, ${staffId}, now() - make_interval(days => ${lent}::int), now() - make_interval(days => ${ended}::int))`;
  }
}
