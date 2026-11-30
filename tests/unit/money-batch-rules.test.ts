import { describe, it, expect } from "vitest";
import { BATCH_CUSTOMERS, INVOICE_INCLUDE, INVOICE_QUERIES } from "@/plugins/quickbooks/connection/client";
import { InvoiceClaims, nextBatch, splitByFamily } from "@/plugins/quickbooks/money/batch-rules";

/** Which invoices of a query about several families are whose (src/plugins/quickbooks/money/batch-rules.ts): never a guess. */
const families = () => new Map([["10", ["10", "11"]], ["20", ["20"]], ["30", ["30", "31"]]]);
const invoice = (Id: unknown, customer: unknown) => ({ Id, CustomerRef: { value: customer } });

describe("splitByFamily", () => {
  it("gives each family the rows of its own customers, in the order they came, and an empty list where there are none", () => {
    const a = invoice("5", "11"), b = invoice("6", "30"), c = invoice("7", "10");
    expect([...splitByFamily([a, b, c], families())!]).toEqual([["10", [a, c]], ["20", []], ["30", [b]]]);
    expect([...splitByFamily([], families())!]).toEqual([["10", []], ["20", []], ["30", []]]);
  });

  it.each<[string, unknown]>([
    ["a customer nobody asked about", invoice("9", "99")],
    ["a customer whose id only starts the same", invoice("9", "101")],
    ["a customer id with a space", invoice("9", " 10")],
    ["a customer id with a zero in front", invoice("9", "010")],
    ["a customer id as a number", invoice("9", 10)],
    ["an empty customer id", invoice("9", "")],
    ["no customer id", { Id: "9", CustomerRef: {} }],
    ["no customer", { Id: "9" }],
    ["a customer that isn't a record", { Id: "9", CustomerRef: "10" }],
    ["a customer list", { Id: "9", CustomerRef: ["10"] }],
    ["the name of something every object has", invoice("9", "constructor")],
    ["no id", { CustomerRef: { value: "10" } }],
    ["an id as a number", invoice(9, "10")],
    ["an id that isn't digits", invoice("9a", "10")],
    ["an id that came before, for the same customer", invoice("1", "10")],
    ["an id that came before, for another family's", invoice("1", "20")],
    ["nothing", null],
    ["text", "10"],
    ["a list", [invoice("9", "10")]],
  ])("is nobody's answer when one row has %s", (_what, odd) => {
    const good = [invoice("1", "10"), invoice("2", "20")];
    expect(splitByFamily(good, families())).not.toBeNull();
    expect(splitByFamily([...good, odd], families())).toBeNull();
    expect(splitByFamily([good[0], odd, good[1]], families())).toBeNull();
  });

  it("is nobody's answer when two families claim one customer, whatever came back", () => {
    expect(splitByFamily([], new Map([["10", ["10", "11"]], ["20", ["20", "11"]]]))).toBeNull();
    expect(splitByFamily([], new Map([["10", ["10", "10"]]]))).toBeNull();
  });

  it("never gives a family a row of a customer it doesn't have, over random answers (seed 20261129)", () => {
    let a = 20261129;
    const upTo = (n: number) => { a = (a * 1103515245 + 12345) & 0x7fffffff; return (a >>> 8) % n; };
    let split = 0, refused = 0;
    for (let i = 0; i < 2_000; i++) {
      const asked = new Map<string, string[]>(Array.from({ length: 1 + upTo(6) }, (_, f) => [`${f * 10}`, Array.from({ length: 1 + upTo(4) }, (_, k) => `${f * 10 + k}`)]));
      const rows = Array.from({ length: upTo(8) }, (_, n) => invoice(String(upTo(60) === 0 ? 1 : n + 1), String(upTo(40) === 0 ? 999 : [...asked.values()].flat()[upTo([...asked.values()].flat().length)])));
      const out = splitByFamily(rows, asked);
      const known = new Set([...asked.values()].flat());
      const sound = rows.every((r) => known.has(String(r.CustomerRef.value))) && new Set(rows.map((r) => r.Id)).size === rows.length;
      expect(out !== null).toBe(sound);
      if (out === null) { refused++; continue; }
      split++;
      for (const [family, theirs] of out) expect(theirs).toEqual(rows.filter((r) => asked.get(family)!.includes(String(r.CustomerRef.value))));
    }
    expect(Math.min(split, refused)).toBeGreaterThan(50);
  });
});

describe("InvoiceClaims", () => {
  const after = (...pages: unknown[][]) => { const c = new InvoiceClaims(); for (const p of pages) c.add(p); return c; };
  it("keeps whose each row says it is, over any number of answers, and one said again the same way is no contradiction", () => {
    const c = after([invoice("1", "10"), invoice("2", "20")], [invoice("3", "99")], [invoice("1", "10")]);
    expect([[...c.customerOf], c.contradicted]).toEqual([[["1", "10"], ["2", "20"], ["3", "99"]], false]);
  });
  it.each<[string, unknown]>([["another customer", invoice("1", "20")], ["no customer", { Id: "1" }], ["no id", { CustomerRef: { value: "10" } }], ["nothing", null]])(
    "is contradicted by a later row that gives an invoice %s, for good, and still keeps the rest", (_what, odd) => {
      const c = after([invoice("1", "10")], [odd, invoice("4", "30")], [invoice("5", "30")]);
      expect([c.contradicted, c.customerOf.get("1"), c.customerOf.get("4"), c.customerOf.get("5")]).toEqual([true, "10", "30", "30"]);
    });
});

describe("nextBatch", () => {
  const sizes = (...customers: number[]) => customers.map((n) => ({ customers: n }));
  it("takes whole families, in order, up to the most customers", () => {
    expect(nextBatch(sizes(3, 4, 3, 1), 10)).toEqual(sizes(3, 4, 3));
    expect(nextBatch(sizes(3, 4, 4, 1), 10)).toEqual(sizes(3, 4)); // the last one would fit, and isn't taken out of order
    expect(nextBatch(sizes(12, 1), 10)).toEqual(sizes(12)); // a family is never cut in two
    expect(nextBatch(sizes(), 10)).toEqual([]);
  });
});

it("keeps the address of a full query under 2,000 characters, with the longest ids and place there can be", () => {
  const ids = Array.from({ length: BATCH_CUSTOMERS }, () => "9".repeat(19));
  const url = new URL(`https://sandbox-quickbooks.api.intuit.com/v3/company/${"9".repeat(19)}/query`);
  for (const [k, v] of Object.entries({ query: INVOICE_QUERIES.inForm(ids, 999_999), include: INVOICE_INCLUDE, minorversion: "75" })) url.searchParams.set(k, v);
  expect(url.href.length).toBeLessThan(2_000);
});
