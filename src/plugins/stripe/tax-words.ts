// What Stripe's card on Store settings says of sales tax, and which buttons it draws (the store sales tax spec, section
// 3), from the club's choice and what Stripe said just now. Pure: no key, address or registration comes near it.
import type { TaxPlaces, TaxSettings } from "./tax-setup";

/** Why Stripe can't work out tax, as the card says it while tax is off and as a refused Turn on answers. */
export const SETUP_WORDS: Record<Exclude<TaxSettings, "active">, string> = {
  pending: "Stripe's tax setup isn't finished. Finish it in Stripe, then check again.",
  denied: "This Stripe key can't read the club's tax setup. Connect a key that can.",
  unknown: "Couldn't reach Stripe just now, so its tax setup isn't known.",
};

/** What turning it on means, asked before it is. */
export const TURN_ON_CONSEQUENCE = "Stripe adds sales tax where the club is registered, and charges the club a fee on those sales. Families see the tax before they pay.";

export type TaxCard = {
  words: string;
  /** Drawn as a warning: tax is on, and families can't check out or no tax is added. */
  warn: boolean;
  /** A second line, once Stripe adds tax. */
  note: string | null;
  /** Where Open tax setup in Stripe leads; null for no such button. */
  setup: string | null;
  checkAgain: boolean;
  /** The press it offers, or none. */
  turn: "on" | "off" | null;
};

/** Stripe's own pages for its tax settings and for the places the club collects tax, in the key's mode. */
const stripePage = (page: "settings/tax" | "tax/locations", livemode: boolean) => `https://dashboard.stripe.com/${livemode ? "" : "test/"}${page}`;

export function taxCard(on: boolean, settings: TaxSettings, places: TaxPlaces, livemode: boolean): TaxCard {
  const turn = on ? "off" as const : null;
  if (settings === "pending") {
    return { words: on ? "Stripe's tax setup isn't finished, so families can't check out. Finish it in Stripe, then check again." : SETUP_WORDS.pending, warn: on,
      note: null, setup: stripePage("settings/tax", livemode), checkAgain: true, turn };
  }
  // Off and ready, it can be turned on whether or not Stripe has a place yet, as the press allows.
  if (!on && settings === "active") return { words: "Not added to orders.", warn: false, note: null, setup: null, checkAgain: false, turn: "on" };
  if (settings === "denied" || places === "denied") return { words: SETUP_WORDS.denied, warn: false, note: null, setup: null, checkAgain: false, turn };
  if (settings === "unknown" || places === "unknown") return { words: SETUP_WORDS.unknown, warn: false, note: null, setup: null, checkAgain: true, turn };
  if (places === "none") {
    return { words: "Stripe has no place where the club collects tax, so it adds none. Add one in Stripe.", warn: true, note: null, setup: stripePage("tax/locations", livemode), checkAgain: false, turn };
  }
  return { words: "Added by Stripe Tax.", warn: false, note: "Stripe goes by the buyer's address. For pickup, you can set a pickup place on each product in Stripe.", setup: null, checkAgain: false, turn };
}
