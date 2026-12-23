import { createHash } from "node:crypto";
import { describe, it, expect } from "vitest";
import { bagStamp, orderWords } from "@/lib/store/rules";
import { addressLines, checkAddress, checkSent, pickupOnlyWords, shipCents, startAddress, trackingLink, type ShipAddress } from "@/lib/store/shipping-rules";

// Shipping's plain rules (docs/superpowers/specs/2026-12-22-store-shipping-design.md, sections 2, 4 and 7).
const setting = { on: true, flatCents: 800, heavyCents: 300 };
const whole: ShipAddress = { name: "Ana Rivera", line1: "12 Example Street", line2: "", city: "Springfield", state: "IL", zip: "62701" };

describe("what shipping costs", () => {
  it("is the flat amount for a light bag, and the extra for every piece of a heavy item", () => {
    expect(shipCents([{ ships: "yes", quantity: 5 }], setting)).toBe(800);
    expect(shipCents([{ ships: "heavy", quantity: 2 }], setting)).toBe(1400);
    expect(shipCents([{ ships: "heavy", quantity: 2 }, { ships: "yes", quantity: 9 }, { ships: "heavy", quantity: 1 }], setting)).toBe(1700);
    expect(shipCents([{ ships: "yes", quantity: 1 }], { on: true, flatCents: 0, heavyCents: 0 })).toBe(0);
  });
  it("is nothing at all for a bag with an item that can't ship, or an empty one", () => {
    expect(shipCents([{ ships: "yes", quantity: 1 }, { ships: "no", quantity: 1 }], setting)).toBeNull();
    expect(shipCents([], setting)).toBeNull();
  });
  it("is in the bag's stamp beside a discount code's, which is as it was for a bag to pick up", () => {
    const lines = [{ id: "a", optionId: "o", quantity: 1, forKey: "family", priceCents: 100 }];
    const code = { codeId: "c", cents: 800 };
    const was = (text: string) => createHash("sha256").update(text).digest("base64url").slice(0, 32);
    // The very stamps the portal made before either: a bag open while the club updates still checks out.
    expect(bagStamp(lines)).toBe(was("a:o:1:family:100"));
    expect(bagStamp(lines, code)).toBe(was("a:o:1:family:100|code:c:800"));
    expect(bagStamp(lines, null, null)).toBe(bagStamp(lines));
    expect(bagStamp(lines, code, null)).toBe(bagStamp(lines, code));
    const all = [bagStamp(lines), bagStamp(lines, null, 0), bagStamp(lines, null, 800), bagStamp(lines, code), bagStamp(lines, code, 0), bagStamp(lines, code, 800)];
    expect(new Set(all).size).toBe(all.length);
  });
});

describe("the words", () => {
  it("name what can only be picked up, and what to do about the rest when there is any", () => {
    expect(pickupOnlyWords(["Seat cushion"], true)).toBe("Seat cushion can only be picked up. To ship the rest, order it on its own.");
    expect(pickupOnlyWords(["Seat cushion", "Flag", "Mug"], true)).toBe("Seat cushion, Flag and Mug can only be picked up. To ship the rest, order them on their own.");
    expect(pickupOnlyWords(["Seat cushion"], false)).toBe("Seat cushion can only be picked up.");
  });
  it("never say an order to ship is ready to pick up", () => {
    expect(orderWords("paid", false, { sent: false }).words).toBe("To be sent");
    expect(orderWords("paid", false, { sent: true }).words).toBe("Sent");
    expect(orderWords("refunded", false, { sent: true }).words).toBe("Refunded");
  });
});

describe("a US address", () => {
  it("is kept trimmed, with a ZIP code of 5 or 9 digits written one way", () => {
    expect(checkAddress({ ...whole, name: "  Ana Rivera " })).toEqual({ ok: true, address: whole });
    for (const zip of ["62701-1234", "627011234", "62701 1234"]) expect(checkAddress({ ...whole, zip })).toMatchObject({ ok: true, address: { zip: "62701-1234" } });
    for (const state of ["PR", "GU", "AE", "DC"]) expect(checkAddress({ ...whole, state }).ok).toBe(true);
  });
  it("says what each part needs", () => {
    expect(checkAddress({ name: " ", line1: "", line2: "", city: "", state: "", zip: "" })).toEqual({ ok: false, errors: {
      name: "Enter the name to put on the parcel.", line1: "Enter the street address.", city: "Enter the city.", state: "Choose the state.", zip: "A ZIP code has 5 digits." } });
    for (const zip of ["6270", "627012", "K1A 0B1", "62701-12", "６２７０１"]) expect(checkAddress({ ...whole, zip })).toMatchObject({ ok: false, errors: { zip: "A ZIP code has 5 digits." } });
    for (const state of ["ON", "il", "Illinois"]) expect(checkAddress({ ...whole, state })).toMatchObject({ ok: false, errors: { state: "Choose the state." } });
    expect(checkAddress({ ...whole, line2: "x".repeat(101) })).toEqual({ ok: false, errors: { line2: "Use 100 characters or fewer." } });
  });
  it("starts as the one the portal holds, when that is a US one", () => {
    const held = { line1: "12 Example Street", line2: "", city: "Springfield", region: "illinois", postalCode: "62701", country: "USA" };
    expect(startAddress("Ana Rivera", held)).toEqual(whole);
    expect(startAddress("Ana Rivera", { ...held, region: "Ill.", postalCode: "627" })).toEqual({ ...whole, state: "", zip: "" });
    const nameAlone = { name: "Ana Rivera", line1: "", line2: "", city: "", state: "", zip: "" };
    expect(startAddress("Ana Rivera", { ...held, country: "Canada" })).toEqual(nameAlone);
    expect(startAddress("Ana Rivera", { ...held, line1: "" })).toEqual(nameAlone);
  });
  it("reads as an envelope does", () => {
    expect(addressLines({ ...whole, line2: "Unit 3" })).toEqual(["Ana Rivera", "12 Example Street", "Unit 3", "Springfield, IL 62701"]);
  });
});

describe("Mark as sent", () => {
  it("takes one of the five carriers, and no number or one of 8 to 40 letters, digits and spaces", () => {
    expect(checkSent({ carrier: "usps", tracking: "  9400 1000 0000  " })).toEqual({ ok: true, carrier: "usps", tracking: "9400 1000 0000" });
    expect(checkSent({ carrier: "none", tracking: "" })).toEqual({ ok: true, carrier: null, tracking: null });
    for (const tracking of ["12345678", "A".repeat(40)]) expect(checkSent({ carrier: "another", tracking }).ok).toBe(true);
    for (const tracking of ["1234567", "A".repeat(41), "12345678&x=1", "12345678/9", "１２３４５６７８"]) expect(checkSent({ carrier: "ups", tracking })).toMatchObject({ ok: false, field: "tracking" });
    for (const carrier of ["", "USPS", "dhl", "constructor"]) expect(checkSent({ carrier, tracking: "" })).toMatchObject({ ok: false, field: "carrier" });
  });
  it("links a number to USPS, UPS or FedEx alone, at the carrier's own fixed address", () => {
    const hosts = (["usps", "ups", "fedex"] as const).map((c) => new URL(trackingLink(c, "1234 5678")!));
    expect(hosts.map((u) => [u.protocol, u.hostname])).toEqual([["https:", "tools.usps.com"], ["https:", "www.ups.com"], ["https:", "www.fedex.com"]]);
    for (const u of hosts) expect(u.href).not.toContain(" ");
    for (const c of ["another", null] as const) expect(trackingLink(c, "12345678")).toBeNull();
    expect(trackingLink("usps", null)).toBeNull();
  });
});
