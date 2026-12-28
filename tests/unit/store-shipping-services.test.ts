import { describe, it, expect } from "vitest";
import { stripeForm } from "@/plugins/stripe/api";
import { shippingAsAsked as stripeAsAsked, shippingFields as stripeFields, subtotalDue } from "@/plugins/stripe/shipping";
import { shippingAsAsked as squareAsAsked, shippingFields as squareFields, taxesOnEveryItem } from "@/plugins/square/shipping";
import { INSTALLED } from "@/plugins/index";
import { STUB_LOCATION, stubCatalog, stubTax } from "../helpers/square-stub";

/** What Stripe and Square are asked to charge for shipping, and the check of what each made (the shipping spec, section 6, slice H3). */
describe("Stripe", () => {
  it("expects the subtotal to be the items alone", () => {
    expect(subtotalDue({ totalCents: 9000, shipCents: 1400, discount: null })).toBe(7600);
    expect(subtotalDue({ totalCents: 7600, shipCents: 0, discount: null })).toBe(7600);
    expect(subtotalDue({ totalCents: 7600, shipCents: null, discount: null })).toBe(7600);
    // A code's money is put back: Stripe's subtotal is before it, with shipping or without.
    const discount = { words: "HOODIE5", cents: 500, on: [] };
    expect(subtotalDue({ totalCents: 8500, shipCents: 1400, discount })).toBe(7600);
    expect(subtotalDue({ totalCents: 7100, shipCents: null, discount })).toBe(7600);
  });

  it("asks for one fixed amount named Shipping, and nothing when there is none to charge", () => {
    expect(Object.fromEntries(stripeForm(stripeFields({ shipCents: 1400 })))).toEqual({
      "shipping_options[0][shipping_rate_data][type]": "fixed_amount", "shipping_options[0][shipping_rate_data][display_name]": "Shipping",
      "shipping_options[0][shipping_rate_data][fixed_amount][amount]": "1400", "shipping_options[0][shipping_rate_data][fixed_amount][currency]": "usd",
      "shipping_options[0][shipping_rate_data][tax_code]": "txcd_92010001", "shipping_options[0][shipping_rate_data][tax_behavior]": "exclusive",
    });
    expect([stripeFields({ shipCents: null }), stripeFields({ shipCents: 0 })]).toEqual([{}, {}]);
  });

  it("takes only one option at the amount asked for", () => {
    const made = (...cents: unknown[]) => ({ shipping_options: cents.map((shipping_amount) => ({ shipping_amount })) });
    expect(stripeAsAsked(made(1400), { shipCents: 1400 })).toBe(true);
    for (const wrong of [made(), made(1300), made(1400, 1400), made("1400"), made(null), {}, null]) expect(stripeAsAsked(wrong, { shipCents: 1400 })).toBe(false);
    expect(stripeAsAsked({}, { shipCents: null })).toBe(true);
  });
});

describe("Square", () => {
  type Item = Record<string, unknown> & { item_data: Record<string, unknown> };
  /** The stub's catalog with these taxes in it, each item with the ids `on` gives it. */
  const catalog = (taxes: Record<string, unknown>[], on: (id: string) => string[], change: (o: Item) => void = () => {}) => [
    ...stubCatalog().map((o) => { if (o.type === "ITEM") { (o as Item).item_data.tax_ids = on(String(o.id)); change(o as Item); } return o; }), ...taxes];
  const here = (objects: unknown[]) => taxesOnEveryItem(objects, STUB_LOCATION);

  it("carries the taxes on every item sold at the location, and none that one of them lacks", () => {
    expect(here(catalog([stubTax("TAXA", "7.5"), stubTax("TAXB", "1")], (id) => (id === "ITEMCAP" ? ["TAXA"] : ["TAXB", "TAXA"])))).toEqual(["TAXA"]);
    expect(here(catalog([stubTax("TAXA", "7.5")], (id) => (id === "ITEMCAP" ? [] : ["TAXA"])))).toEqual([]);
    expect(here(catalog([], () => []))).toEqual([]);
    expect(here([stubTax("TAXA", "7.5")])).toEqual([]);
  });

  it("asks nothing of items not sold there, but counts one sold only at the register", () => {
    // Archived, and sold only at another location: neither is taxed, and neither matters.
    expect(here(catalog([stubTax("TAXA", "7.5")], (id) => (["ITEMOLD", "ITEMELSEWHERE"].includes(id) ? [] : ["TAXA"])))).toEqual(["TAXA"]);
    expect(here(catalog([stubTax("TAXA", "7.5")], (id) => (id === "ITEMDONATE" ? [] : ["TAXA"])))).toEqual([]);
  });

  it("passes over a tax turned off or of another location, and an item marked not taxable", () => {
    expect(here(catalog([stubTax("TAXA", "7.5", { enabled: false }), stubTax("TAXB", "2", { elsewhere: true }), stubTax("TAXC", "1")], () => ["TAXA", "TAXB", "TAXC"]))).toEqual(["TAXC"]);
    expect(here(catalog([stubTax("TAXA", "7.5")], () => ["TAXA"], (o) => { if (o.id === "ITEMCAP") o.item_data.is_taxable = false; }))).toEqual([]);
  });

  it("asks for one charge on the whole order, its taxes named by the charge alone, and nothing when there is none", () => {
    expect(squareFields({ cents: 800, taxIds: ["TAXA"] })).toEqual({
      service_charges: [{ uid: "shipping", name: "Shipping", amount_money: { amount: 800, currency: "USD" }, calculation_phase: "SUBTOTAL_PHASE", treatment_type: "LINE_ITEM_TREATMENT", scope: "ORDER",
        taxable: true, applied_taxes: [{ tax_uid: "shipping-tax-1" }] }],
      taxes: [{ uid: "shipping-tax-1", catalog_object_id: "TAXA", scope: "LINE_ITEM" }],
    });
    const untaxed = squareFields({ cents: 800, taxIds: [] });
    expect(untaxed).not.toHaveProperty("taxes");
    const [charge] = (untaxed as { service_charges: object[] }).service_charges;
    expect(charge).toMatchObject({ taxable: false });
    expect(charge).not.toHaveProperty("applied_taxes");
    expect(squareFields(null)).toEqual({});
  });

  it("takes only one charge at the amount asked for with every tax on it, and no item taxed twice", () => {
    const usd = (amount: number, currency = "USD") => ({ amount, currency });
    const taxes = [{ uid: "s", catalog_object_id: "TAXA" }, { uid: "auto", catalog_object_id: "TAXA" }];
    const charge = (o: object = {}) => ({ amount_money: usd(800), applied_taxes: [{ tax_uid: "s" }], ...o });
    const made = (service_charges: unknown[], line: string[] = ["auto"]) => ({ taxes, service_charges, line_items: [{ applied_taxes: line.map((tax_uid) => ({ tax_uid })) }] });
    const asked = { cents: 800, taxIds: ["TAXA"] };
    expect(squareAsAsked(made([charge()]), asked)).toBe(true);
    for (const wrong of [made([]), made([charge(), charge()]), made([charge({ amount_money: usd(700) })]), made([charge({ amount_money: usd(800, "CAD") })]), made([charge({ applied_taxes: [] })]),
      made([charge({ applied_taxes: [{ tax_uid: "gone" }] })]), made([charge()], ["auto", "s"]), made([charge()], []), made([charge()], ["auto", "unknown"]), made([charge({ applied_taxes: [{ tax_uid: "s" }, { tax_uid: "auto" }] })]), {}, null]) {
      expect(squareAsAsked(wrong, asked), JSON.stringify(wrong)).toBe(false);
    }
    // One untaxed item: the shipping has no tax, so none may come back on it, while the items keep their own.
    const untaxed = { cents: 800, taxIds: [] };
    expect(squareAsAsked(made([charge({ applied_taxes: [] })]), untaxed)).toBe(true);
    expect(squareAsAsked(made([charge()]), untaxed)).toBe(false);
    // A line a code made free may come back with no tax; the shipping and every other line still may not, nor it with one twice.
    expect(squareAsAsked(made([charge()], []), asked, new Set([0]))).toBe(true);
    for (const wrong of [made([charge({ applied_taxes: [] })], []), made([charge()], ["auto", "s"])]) expect(squareAsAsked(wrong, asked, new Set([0]))).toBe(false);
    expect(squareAsAsked(made([charge()], []), asked, new Set([1]))).toBe(false);
    expect(squareAsAsked({}, null)).toBe(true);
  });
});

it("Stripe and Square say they can ship, QuickBooks doesn't, and only Square has a word about it", () => {
  const checkout = (key: string) => INSTALLED.find((p) => p.key === key)!.slots["store.checkout"]!;
  expect(["stripe", "square", "quickbooks"].map((k) => checkout(k).ships)).toEqual([true, true, undefined]);
  expect(["stripe", "square", "quickbooks"].map((k) => checkout(k).shipsNote)).toEqual([undefined, "Square doesn't change tax by address. Check with Square before shipping to other states.", undefined]);
});
