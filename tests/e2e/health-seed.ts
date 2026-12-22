import type postgres from "postgres";
import type { SecretBox } from "../../src/lib/crypto/secret-box";

/**
 * Students' health details as scripts/seed-e2e.ts seeds them (issue #306): on, with the seeded Admin as the one reader;
 * added for both the Quetzalcoatl family's students and for the second family's Wolfgang, whose words that family must
 * never see (OTHER_FAMILIES, tests/e2e/parent-session.spec.ts); and one trip sheet still to be used. Xochitl's and
 * Wolfgang's records are given fixed ids, so the specs can open their pages.
 */
export const E2E_HEALTH = {
  sheet: "4ea17000-0000-4000-8000-0000000000a1",
  own: "4ea17000-0000-4000-8000-0000000000b1",
  other: "4ea17000-0000-4000-8000-0000000000b3",
  allergies: "Tree nuts. Give the pen in the red pouch, then call 911.",
  medicines: "Inhaler before running",
  contact: "Ximena Quetzalcoatl",
  otherAllergies: "Wolfsbane pollen",
  otherContact: "Waldemar Neighborly",
} as const;

/** Gives those two students' app records their fixed ids, before anything but their links names them. */
export async function fixStudentIds(tx: postgres.TransactionSql): Promise<void> {
  for (const [customer, id] of [["E2E-S1", E2E_HEALTH.own], ["E2E-S3", E2E_HEALTH.other]] as const) {
    const [link] = await tx`SELECT id, student_id FROM accounting_link WHERE customer_id = ${customer} AND student_id IS NOT NULL`;
    if (!link) throw new Error(`seed-e2e: no student record of ${customer}`);
    await tx`INSERT INTO student (id, family_id, name, active) SELECT ${id}::uuid, family_id, name, active FROM student WHERE id = ${link.student_id as string}`;
    await tx`UPDATE accounting_link SET student_id = ${id} WHERE id = ${link.id as string}`;
    await tx`DELETE FROM student WHERE id = ${link.student_id as string}`;
  }
}

const details = (o: { allergies?: string; medicines?: string; nothing?: boolean; contact: string; relation: string }) => ({
  nothing: o.nothing ?? false, allergies: o.allergies ?? "", medicines: o.medicines ?? "", other: "", contacts: [{ name: o.contact, relation: o.relation, phone: "512-555-0163" }] });

export async function storeHealth(tx: postgres.TransactionSql, box: SecretBox, o: { staffId: string; zeldaId: string;
  familyOf: (customer: string) => Promise<string>; studentOf: (customer: string) => Promise<string> }): Promise<void> {
  const h = E2E_HEALTH;
  await tx`INSERT INTO setting (key, value) SELECT 'student_health', jsonb_build_object('on', true, 'deletesOn', to_char(current_date + 180, 'YYYY-MM-DD'),
    'lawyer', jsonb_build_object('by', ${o.staffId}::text, 'name', 'E2E Admin', 'on', to_char(current_date - 30, 'YYYY-MM-DD')))`;
  await tx`INSERT INTO health_reader (staff_user_id, added_by) VALUES (${o.staffId}, ${o.staffId})`;
  for (const [customer, familyCustomer, said, days] of [
    ["E2E-S1", "E2E-FAMILY", details({ allergies: h.allergies, medicines: h.medicines, contact: h.contact, relation: "Aunt" }), 20],
    ["E2E-S2", "E2E-FAMILY", details({ nothing: true, contact: h.contact, relation: "Aunt" }), 20],
    ["E2E-S3", "E2E-FAMILY-2", details({ allergies: h.otherAllergies, contact: h.otherContact, relation: "Neighbor" }), 41],
  ] as const) {
    const student = await o.studentOf(customer), family = await o.familyOf(familyCustomer);
    const sealed = box.seal(JSON.stringify(said), `student_health:${student}:${family}`);
    await tx`INSERT INTO student_health (student_id, family_id, details_ciphertext, details_key_id, checked_at, checked_by, version)
      VALUES (${student}, ${family}, ${sealed.ciphertext}, ${sealed.keyId}, now() - ${days} * interval '1 day', ${o.zeldaId}, gen_random_uuid())`;
  }
  await tx`INSERT INTO health_sheet (id, trip_name, trip_on, trip_ends_on, student_ids, printed_by)
    VALUES (${h.sheet}, 'Regional contest', current_date + 9, current_date + 10, ${[await o.studentOf("E2E-S1"), await o.studentOf("E2E-S2")]}::uuid[], ${o.staffId})`;
}
