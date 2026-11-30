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
 * with no limit in the way. Afterwards it checks that nothing was counted, read or renewed, and only then puts
 * `token_mode` back: `work` must wait for every press's answer. After any failure a press may still be under way on the
 * server, so it stays off for the rest of the run, never put back in a `finally`.
 */
export async function withoutQuickBooksTokens(sql: postgres.Sql, work: () => Promise<void>): Promise<void> {
  const tried = async () => [
    (await sql`SELECT coalesce(sum(count), 0)::int AS n FROM qbo_call_count`)[0]!.n,
    (await sql`SELECT last_error, last_error_at, last_token_refresh_at FROM qbo_connection`)[0],
    (await sql`SELECT count(*)::int AS n FROM audit_log WHERE action IN ('money.items.read', 'money.items.read.failed', 'quickbooks.token_refresh.failed', 'quickbooks.relay.token_refresh.failed')`)[0]!.n,
  ];
  const rows = await sql`SELECT token_mode FROM qbo_connection`;
  expect(rows).toHaveLength(1);
  await sql`UPDATE qbo_connection SET token_mode = NULL`;
  expect((await sql`SELECT token_mode FROM qbo_connection`)[0]!.token_mode).toBeNull(); // before anything is pressed
  const before = await tried();
  await work();
  expect(await tried()).toEqual(before);
  await sql`UPDATE qbo_connection SET token_mode = ${rows[0]!.token_mode as string | null}`;
}
