import type postgres from "postgres";
import { E2E_VOLUNTEER } from "./volunteer-seed";

/**
 * A full shift for the waitlist's specs, on the seed's "Pancake breakfast" (20 days ahead, so before its turnover): one
 * place, the Rivera family's, whose guardian and student are the griddle's own sign-up. `remove()` takes away the shift
 * and everything on it, so the seed is left as it was found.
 */
export async function fullShift(sql: postgres.Sql, o: { requirementId?: string } = {}) {
  const [shift] = await sql`INSERT INTO volunteer_shift (event_id, starts_at, ends_at, places, role) VALUES (${E2E_VOLUNTEER.event}, '12:00', '14:00', 1, 'Raffle') RETURNING id, event_id`;
  const id = shift!.id as string;
  if (o.requirementId) await sql`INSERT INTO volunteer_shift_requirement (shift_id, requirement_id) VALUES (${id}, ${o.requirementId})`;
  await sql`INSERT INTO volunteer_signup (shift_id, family_id, signed_up_by, filler_kind, filler_parent_id, student_id, filler_name)
    SELECT ${id}, family_id, signed_up_by, filler_kind, filler_parent_id, student_id, filler_name FROM volunteer_signup WHERE shift_id = ${E2E_VOLUNTEER.griddle} AND cancelled_at IS NULL LIMIT 1`;
  return {
    id, eventId: shift!.event_id as string,
    /** The other family's guardian waits too, first in line. */
    waitFromOther: () => sql`INSERT INTO volunteer_waitlist (shift_id, family_id, asked_by, filler_kind, filler_parent_id, filler_name, created_at)
      SELECT s.shift_id, s.family_id, p.id, 'guardian', p.id, p.name, now() - interval '1 day' FROM volunteer_signup s JOIN parent p ON p.email = 'ana@example.com' WHERE s.shift_id = ${id}`,
    remove: async () => {
      await sql`DELETE FROM volunteer_waitlist WHERE shift_id = ${id}`;
      await sql`DELETE FROM volunteer_signup WHERE shift_id = ${id}`;
      await sql`DELETE FROM volunteer_shift_requirement WHERE shift_id = ${id}`;
      await sql`DELETE FROM volunteer_shift WHERE id = ${id}`;
    },
  };
}
