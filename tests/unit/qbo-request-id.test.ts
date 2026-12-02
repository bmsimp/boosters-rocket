import { describe, it, expect } from "vitest";
import { isRequestId, newRequestKey, requestIdOf } from "@/plugins/quickbooks/connection/request-id";

const KEY = "0b6f3c1e-2d4a-4e5f-8a9b-1c2d3e4f5a6b";

describe("Intuit's request ID on a write (src/plugins/quickbooks/connection/request-id.ts)", () => {
  it("is the same for the same key and the same request, read back from jsonb with its keys in another order", () => {
    const sent = { name: "Okafor Family", typeQboId: "1", parentQboId: null, billWithParent: false, email: null };
    const readBack = { email: null, name: "Okafor Family", parentQboId: null, typeQboId: "1", billWithParent: false };
    expect(requestIdOf(KEY, "customer.create", sent)).toBe(requestIdOf(KEY, "customer.create", readBack));
    expect(requestIdOf(KEY, "customer.rename", ["12", "0", "Leon Rivera"])).toBe(requestIdOf(KEY, "customer.rename", ["12", "0", "Leon Rivera"]));
  });

  it("is a new ID for any change to the request: a new version, a changed name, another write, another key", () => {
    const first = requestIdOf(KEY, "customer.rename", ["12", "0", "Leon Rivera"]);
    expect(new Set([
      first,
      requestIdOf(KEY, "customer.rename", ["12", "1", "Leon Rivera"]),
      requestIdOf(KEY, "customer.rename", ["12", "0", "Leon R. Rivera"]),
      requestIdOf(KEY, "customer.move", ["12", "0", "Leon Rivera"]),
      requestIdOf(newRequestKey(), "customer.rename", ["12", "0", "Leon Rivera"]),
      requestIdOf(KEY, "invoice.create", { units: 1, unitCents: 100 }),
      requestIdOf(KEY, "invoice.create", { units: 1, unitCents: 100, billEmail: "a@example.com" }),
    ]).size).toBe(7);
  });

  it("refuses anything but plain values, which would hash alike whatever they held", () => {
    for (const v of [new Date(0), new Map([["a", 1]]), new Set([1])]) expect(() => requestIdOf(KEY, "invoice.create", { v }), String(v)).toThrow(TypeError);
  });

  it("leaves out a field that isn't sent, as JSON does", () => {
    expect(requestIdOf(KEY, "invoice.create", { units: 1, billEmail: undefined })).toBe(requestIdOf(KEY, "invoice.create", { units: 1 }));
  });

  it("is a UUID, 36 characters, under Intuit's 50: a hash, so it carries nothing of what was sent", () => {
    const id = requestIdOf(KEY, "customer.contact", ["11", "3", { phone: "512-555-0199" }]);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(id).toHaveLength(36);
    expect(isRequestId(id)).toBe(true);
    expect(isRequestId(newRequestKey())).toBe(true);
    for (const v of ["", "abc", `${id}x`, id.toUpperCase(), null, undefined, 42]) expect(isRequestId(v), String(v)).toBe(false);
  });
});
