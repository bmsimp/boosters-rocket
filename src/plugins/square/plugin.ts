// The Square store plugin's manifest (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 4, slice P1):
// the club's store is in Square. It fills the store slots: the catalog read from Square's Catalog and Inventory APIs,
// a payment link per order, the orders read back, the webhook's signature check, and the Connect step on Store
// settings. It fills the dues slots too (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md, slice D3), so
// families can pay their dues on Square whether the store is there or not. Plain data, and functions that load its code only when called: it imports none of it.
import { ACTION_NAMES } from "@/lib/audit/actions";
import { createElement } from "react";
import type { Plugin } from "../types";

const ACTIONS = ["store.connected", "store.disconnected", "square.app.saved", "square.connect_way.saved", "square.connect.refused"];

export const square = {
  key: "square",
  kind: "store",
  name: "Square",
  // Connecting the club's Square account is Store settings' own permission, an Admin's alone.
  permissions: [{ name: "Settings.Store.ReadWrite", adminOnly: true, own: false }],
  auditActions: Object.fromEntries(ACTIONS.map((a) => [a, ACTION_NAMES[a]!])),
  tables: ["square_connection", "square_payment_link"],
  settings: "square",
  pages: [{ path: "/staff/settings/square", door: "staff", permission: "Settings.Store.ReadWrite" }],
  // No job of its own: the core's store job reads the catalog and the orders back every 15 minutes, and the access
  // token is renewed by the first call that finds it near its end (./connection.ts, squareSession()).
  jobs: [],
  runJobs: async () => [],
  health: async () => (await import("@/plugins/square/health")).squareHealthLines(),
  slots: {
    // What it holds through Boosters Rocket Connect, the core's registration: tokens through the relay, or a connect in progress.
    "connect.holds": {
      name: "Square", settings: { href: "/staff/settings/square", label: "Square settings" },
      connect: { href: "/staff/settings/square", label: "Connect Square" },
      held: async (tx) => (await import("@/plugins/square/connection")).relayHold(tx),
      connected: async () => Boolean((await (await import("@/plugins/square/connection")).squareRow())?.tokenMode),
    },
    "settings.status": async (health) => (await import("@/plugins/square/health")).squareSettingsStatus(health),
    "store.catalog": {
      read: async () => (await import("@/plugins/square/catalog")).readSquareCatalog(),
      ownsPhotoHost: async (host) => (await import("@/plugins/square/catalog")).isSquarePhotoHost(host),
      manageUrl: "https://app.squareup.com/dashboard/items/library",
      // A tracked variation's stock is Square's Inventory, moved by the orders Square takes.
      keepsCount: true,
    },
    "store.checkout": {
      begin: async (order) => (await import("@/plugins/square/checkout")).beginSquareCheckout(order),
      // Each item's own taxes are set in Square, and any item may have one.
      mayAddTax: async () => true,
      takesCodes: true,
      ships: true,
      shipsNote: "Square doesn't change tax by address. Check with Square before shipping to other states.",
    },
    "store.orders": {
      states: async (refs) => (await import("@/plugins/square/orders")).squareOrderStates(refs),
      cancel: async (ref) => (await import("@/plugins/square/orders")).cancelSquareOrder(ref),
    },
    "dues.checkout": { begin: async (payment) => (await import("@/plugins/square/dues")).beginSquareDues(payment) },
    "dues.payments": {
      states: async (refs) => (await import("@/plugins/square/dues")).squareDuesStates(refs),
      cancel: async (ref) => (await import("@/plugins/square/dues")).cancelSquareDues(ref),
    },
    "store.webhook": {
      verify: async (body, headers) => (await import("@/plugins/square/webhook")).verifySquareNotice(body, headers),
    },
    "store.connect": {
      status: async () => (await import("@/plugins/square/connection")).squareStatus(),
      step: async (o) => {
        const { SquareStep } = await import("@/plugins/square/step");
        return createElement(SquareStep, { canChange: o.canChange });
      },
    },
  },
} satisfies Plugin;
