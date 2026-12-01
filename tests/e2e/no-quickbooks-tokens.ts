import { expect } from "@playwright/test";
import type postgres from "postgres";

/**
 * Runs a press that could read QuickBooks so that nothing it does can reach Intuit, or Boosters Rocket Connect, even if
 * what should stop it first (the read's limits) failed. The seed's tokens are made up, but its addresses are Intuit's.
 *
 * Every request to QuickBooks takes its token from accessToken() or accessTokenForPage()
 * (src/plugins/quickbooks/connection/client.ts), and both need the environment of the tokens held, which `token_mode`
 * names. With none, they refuse ("not_connected") before a token is opened, or renewed at Intuit or the relay. The
 * company and the stored token stay, which is all the pages ask for. store-books-move.test.ts proves it on the stub,
 * with no limit in the way. Afterwards it checks that no read or renewal was kept, and that no call is counted so
 * far (counts are saved up to 5 seconds late, so that alone proves nothing), and only then puts
 * `token_mode` back: `work` must wait for every press's answer from the server. After any failure a press may still be
 * under way there, so this leaves it off, never put back in a `finally`. A test that finds it off leaves it off too
 * (but quickbooks.spec.ts sets it to the seed's, minutes later in a whole run).
 *
 * `triesReads`: the work makes a press that tries a read, which must be refused for want of a token. Then each try kept
 * is one of those, and still nothing is counted or renewed.
 */
export async function withoutQuickBooksTokens(sql: postgres.Sql, work: () => Promise<void>, o: { triesReads?: boolean } = {}): Promise<void> {
  const [{ last }] = await sql<[{ last: string }]>`SELECT coalesce(max(id), 0)::text AS last FROM audit_log`;
  const tried = async () => [
    (await sql`SELECT coalesce(sum(count), 0)::int AS n FROM qbo_call_count`)[0]!.n,
    (await sql`SELECT last_error, last_error_at, last_token_refresh_at FROM qbo_connection`)[0],
  ];
  const rows = await sql`SELECT token_mode FROM qbo_connection`;
  expect(rows).toHaveLength(1);
  await sql`UPDATE qbo_connection SET token_mode = NULL`;
  expect((await sql`SELECT token_mode FROM qbo_connection`)[0]!.token_mode).toBeNull(); // before anything is pressed
  const before = await tried();
  await work();
  expect(await tried()).toEqual(before);
  const kept = (await sql`SELECT action, after->>'code' AS code FROM audit_log WHERE id > ${last}::bigint
    AND action IN ('money.items.read', 'money.items.read.failed', 'quickbooks.token_refresh.failed', 'quickbooks.relay.token_refresh.failed')`).map((r) => `${r.action} ${r.code}`);
  expect(kept.filter((k) => !o.triesReads || k !== "money.items.read.failed not_connected")).toEqual([]);
  if (o.triesReads) expect(kept.length).toBeGreaterThan(0);
  await sql`UPDATE qbo_connection SET token_mode = ${rows[0]!.token_mode as string | null}`;
}
