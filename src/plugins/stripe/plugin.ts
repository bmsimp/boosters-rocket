// The Stripe store plugin's manifest (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 4 and slice P2):
// the club's store is in its own Stripe account. Products and Prices are read from Stripe and copied by the core; the
// portal keeps each size's stock, which Stripe doesn't; a family pays for its whole bag on one Stripe Checkout page and
// is sent back to its order; Stripe's signed webhook names the Sessions to read back. Connected with the club's own
// key on Store settings, the only way since issue #236 (no call goes to Boosters Rocket Connect). Families may pay their
// dues there too, connected on Integrations, whether or not the store is (the dues slots). Plain data, and
// functions that load its code only when called: it imports none, so reading the plugin list pulls none in.
import { ACTION_NAMES } from "@/lib/audit/actions";
import type { Plugin } from "../types";

/**
 * The audit actions the Stripe store writes, beside the core store's. `store.connect.refused` is no longer written (the
 * connect through Boosters Rocket was removed, issue #236), but keeps its words so old rows still read.
 */
const ACTIONS = ["store.connected", "store.disconnected", "store.connect.refused", "store.stock.set", "store.tax.changed"] as const;

export const stripe = {
  key: "stripe",
  kind: "store",
  name: "Stripe",
  // It brings no permission of its own: Store settings' (Admin only) connects it, and Store items' sets its stock.
  permissions: [
    { name: "Settings.Store.ReadWrite", adminOnly: true, own: false },
    { name: "Store.Items.ReadWrite", adminOnly: false, own: false },
  ],
  auditActions: Object.fromEntries(ACTIONS.map((a) => [a, ACTION_NAMES[a]!])),
  tables: ["stripe_connection"],
  // Its Settings item is Store settings, where its Connect step is drawn (`store.connect`).
  settings: "store",
  pages: [
    { path: "/staff/store/stripe", door: "staff", permission: "Store.Items.ReadWrite" },
  ],
  // The core's store job copies the catalog and reads orders back (src/lib/store/job.ts): the plugin has none of its own.
  jobs: [],
  runJobs: async () => [],
  health: async () => (await import("@/plugins/stripe/health")).stripeHealthLines(),
  slots: {
    "store.catalog": {
      read: async () => (await import("@/plugins/stripe/catalog")).readStripeCatalog(),
      manageUrl: "https://dashboard.stripe.com/products",
    },
    "store.checkout": {
      begin: async (order) => (await import("@/plugins/stripe/checkout")).beginStripeCheckout(order),
      takesCodes: true,
      ships: true,
      // The club's choice of Stripe Tax, as kept: Stripe is asked nothing.
      mayAddTax: async () => (await import("@/plugins/stripe/keys")).stripeAddsTax(),
      // The same choice: with Stripe Tax on, a shipped order is taxed by the parcel's address.
      taxesByAddress: async () => (await import("@/plugins/stripe/keys")).stripeAddsTax(),
    },
    "store.orders": {
      states: async (refs) => (await import("@/plugins/stripe/orders")).stripeStates(refs),
      cancel: async (ref) => (await import("@/plugins/stripe/orders")).cancelStripe(ref),
      discountOver: async (reference) => (await import("@/plugins/stripe/coupon")).deleteOrderCoupon(reference),
    },
    // Families' dues, whether or not the club's store is here (docs/agents/dues.md).
    "dues.checkout": {
      begin: async (payment) => (await import("@/plugins/stripe/dues")).beginStripeDues(payment),
    },
    "dues.payments": {
      states: async (refs) => (await import("@/plugins/stripe/dues")).stripeDuesStates(refs),
      cancel: async (ref) => (await import("@/plugins/stripe/dues")).cancelStripeDues(ref),
    },
    "store.webhook": {
      verify: async (body, headers) => (await import("@/plugins/stripe/webhook")).verifyStripeNotice(body, headers),
    },
    "store.connect": {
      status: async (tx) => (await import("@/plugins/stripe/keys")).stripeStatus(tx),
      step: async (o) => (await import("@/plugins/stripe/step")).stripeStep(o),
    },
    // Its stock page, in the Money group after Store items.
    "staff.menu": [
      { group: "Money", href: "/staff/store/stripe", label: "Stripe stock", about: "How many of each size you have, since Stripe doesn't count them.",
        needs: ["Store.Items.ReadWrite"], after: "/staff/store/items" },
    ],
  },
} as const satisfies Plugin;
