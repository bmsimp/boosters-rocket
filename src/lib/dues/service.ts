// Whether families can pay their dues online now, and on which service (docs/agents/dues.md): only while payments are
// tracked by hand (books take dues through their own invoices, and dues that aren't tracked aren't owed) and the plugin
// `dues.service` names is on, fills both dues slots and is connected. It names no family. Parent code may import it
// (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts).
import "server-only";
import type { Tx } from "@/lib/db/client";
import { paymentTracking } from "@/lib/settings/payments";
import { duesProvider } from "@/plugins/index";
import type { Plugin } from "@/plugins/types";

export async function duesTakenOn(tx?: Tx): Promise<Plugin | null> {
  const plugin = (await paymentTracking(tx)).kind === "byHand" ? await duesProvider(tx) : null;
  // Chosen first and connected after, so it may not be yet. One with nothing to connect is ready as it is.
  const connect = plugin?.slots["store.connect"];
  return !connect || (await connect.status(tx)).connected ? plugin : null;
}
