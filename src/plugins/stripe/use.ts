// Staff only: what the club uses its Stripe account for now, for the words of its Connect step and what connecting does:
// the club's store, families' dues (while payments are tracked by hand), or both. Before either is chosen it is the store.
import "server-only";
import { paymentTracking } from "@/lib/settings/payments";
import { duesProvider, storeProvider } from "@/plugins/index";

export async function stripeUse(): Promise<{ store: boolean; dues: boolean }> {
  const [store, service, tracking] = await Promise.all([storeProvider(), duesProvider(), paymentTracking()]);
  const dues = service?.key === "stripe" && tracking.kind === "byHand";
  return { store: store?.key === "stripe" || !dues, dues };
}
