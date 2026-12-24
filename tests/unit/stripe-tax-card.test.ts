import { describe, it, expect } from "vitest";
import { taxCard } from "@/plugins/stripe/tax-words";

/** Stripe's card on Store settings, Sales tax (docs/superpowers/specs/2026-12-22-store-sales-tax-design.md, section 3). */
const buttons = (c: ReturnType<typeof taxCard>) => [...(c.setup ? ["setup"] : []), ...(c.checkAgain ? ["again"] : []), ...(c.turn ? [c.turn] : [])];

describe("what the card says of sales tax", () => {
  it("while off: the default, the setup not finished, a key that can't read it, and Stripe not answering", () => {
    const ready = taxCard(false, "active", "some", true);
    expect([ready.words, ready.note, buttons(ready)]).toEqual(["Not added to orders.", null, ["on"]]);
    // No place yet, or not known, doesn't stop turning it on.
    for (const places of ["none", "unknown"] as const) expect(taxCard(false, "active", places, true)).toEqual(ready);
    const pending = taxCard(false, "pending", "none", true);
    expect([pending.words, buttons(pending)]).toEqual(["Stripe's tax setup isn't finished. Finish it in Stripe, then check again.", ["setup", "again"]]);
    const denied = taxCard(false, "denied", "denied", true);
    expect([denied.words, buttons(denied)]).toEqual(["This Stripe key can't read the club's tax setup. Connect a key that can.", []]);
    const unknown = taxCard(false, "unknown", "unknown", true);
    expect([unknown.words, buttons(unknown)]).toEqual(["Couldn't reach Stripe just now, so its tax setup isn't known.", ["again"]]);
  });

  it("while on: adding tax, with no place, and each way Stripe isn't ready, always with a way to turn it off", () => {
    const on = taxCard(true, "active", "some", true);
    expect([on.words, on.note, buttons(on)]).toEqual(["Added by Stripe Tax.",
      "Stripe goes by the buyer's address. For pickup, you can set a pickup place on each product in Stripe.", ["off"]]);
    const none = taxCard(true, "active", "none", true);
    expect([none.words, none.note, buttons(none)]).toEqual(["Stripe has no place where the club collects tax, so it adds none. Add one in Stripe.", null, ["setup", "off"]]);
    const pending = taxCard(true, "pending", "some", true);
    expect([pending.words, buttons(pending)]).toEqual(["Stripe's tax setup isn't finished, so families can't check out. Finish it in Stripe, then check again.", ["setup", "again", "off"]]);
    expect(buttons(taxCard(true, "denied", "some", true))).toEqual(["off"]);
    expect(buttons(taxCard(true, "active", "unknown", true))).toEqual(["again", "off"]);
  });

  it("warns only while tax is on and families can't check out, or no place adds any", () => {
    const cards = [["active", "some"], ["active", "none"], ["pending", "some"], ["denied", "some"], ["unknown", "some"]] as const;
    expect(cards.map(([s, p]) => taxCard(true, s, p, true).warn)).toEqual([false, true, true, false, false]);
    expect(cards.map(([s, p]) => taxCard(false, s, p, true).warn)).toEqual([false, false, false, false, false]);
  });

  it("opens the settings when they aren't finished and the places when there is none, in the key's mode", () => {
    expect(taxCard(false, "pending", "none", true).setup).toBe("https://dashboard.stripe.com/settings/tax");
    expect(taxCard(false, "pending", "none", false).setup).toBe("https://dashboard.stripe.com/test/settings/tax");
    expect(taxCard(true, "active", "none", true).setup).toBe("https://dashboard.stripe.com/tax/locations");
    expect(taxCard(true, "active", "none", false).setup).toBe("https://dashboard.stripe.com/test/tax/locations");
  });
});
