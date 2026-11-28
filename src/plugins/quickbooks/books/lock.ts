// The roster lock for a QuickBooks press (stage 5's slice P9): lockRosterAs() (src/lib/seasons/roster-lock.ts), and then
// QuickBooks still on, read under it. A turn-off holds the same lock exclusively until it has committed
// (src/lib/settings/turn-off.ts), so a press that passed its guard while QuickBooks was on, and waited here for the
// turn-off, reads it off and queues nothing: it is answered as a page drawn for another roster, to be reloaded.
import type { Tx } from "@/lib/db/client";
import { lockRosterAs } from "@/lib/seasons/roster-lock";
import { pluginOn } from "@/plugins";

export async function lockBooksAs(tx: Tx, tag: string): Promise<boolean> {
  return (await lockRosterAs(tx, tag)) && (await pluginOn("quickbooks", tx));
}
