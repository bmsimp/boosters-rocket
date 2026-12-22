import type postgres from "postgres";

/**
 * A parent's request for another guardian (issue #275) as scripts/seed-e2e.ts stores it: Ana Rivera's, waiting, for the
 * Rivera family. No spec answers it, so both passes of a run find it; one that needs a request to answer makes its own.
 */
export const E2E_REQUEST = { id: "9a4d0000-0000-4000-8000-0000000000a1", name: "Quillon Marsh", email: "quillon.marsh@e2e-asked.example" } as const;

/** Takes away every request but the seeded one, and the day's count of asks, so each pass starts from the seed. */
export async function clearRequests(sql: postgres.Sql): Promise<void> {
  await sql`DELETE FROM guardian_request WHERE id <> ${E2E_REQUEST.id}`;
  await sql`DELETE FROM rate_limit_event WHERE kind = 'guardian_ask_parent'`;
}
