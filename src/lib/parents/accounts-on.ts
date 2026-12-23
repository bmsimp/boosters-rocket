// Which outside accounts the club lets parents sign in with (the spec of 2026-12-21, slice 3): one setting, read by the
// door, the last check of a sign-in and the pages, and written only by an Admin's switch (account-switch.ts). Apart from
// connected-accounts.ts so the door's checks can read it without what connecting needs. Server only; parent code.
import "server-only";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db/client";
import { setting } from "@/lib/db/schema";
import type { AccountProvider } from "./account-providers";

export const ACCOUNTS_ON_KEY = "parents.outside_accounts";
export type AccountsOn = Record<AccountProvider, boolean>;
export const storedAccountsOn = z.object({ google: z.boolean().default(false), microsoft: z.boolean().default(false) });

/** Which providers parents may use. None stored, and a value that can't be read, are both off. */
export async function accountsOn(q: Pick<typeof db, "select"> = db): Promise<AccountsOn> {
  const [row] = await q.select({ value: setting.value }).from(setting).where(eq(setting.key, ACCOUNTS_ON_KEY));
  const parsed = storedAccountsOn.safeParse(row?.value);
  return parsed.success ? parsed.data : { google: false, microsoft: false };
}
