import { describe, expect, it } from "vitest";
import { passkeysWork, readCeremony, STAFF_PASSKEY_CHECK, toSetUpAction, toStaffCheck } from "@/app/staff/sign-in/ceremony";
import { presentAndVerified, readStaffAssertion, readStaffRegistration } from "@/lib/staff/signin/webauthn-input";
import { assertionFor, makePasskeyKey, registrationFor } from "../helpers/passkey-keys";

/** The browser side of staff passkeys, and the reading of what it sends, both pure (slice 1, issue #312). */
const AT = { origin: "https://portal.example", rpId: "portal.example" };
const key = makePasskeyKey();
const assertion = assertionFor(key, "Y2hhbGxlbmdl", AT), registration = registrationFor(key, "Y2hhbGxlbmdl", AT);

describe("the ceremonies", () => {
  it("a sign-in's one verify request goes to the portal's check on this origin, unchanged otherwise", () => {
    const sent = toStaffCheck(AT.origin).onRequest({ url: "https://portal.example/api/auth/staff/passkey/verify-authentication", body: "b", method: "POST" });
    expect(sent).toMatchObject({ body: "b", method: "POST" });
    expect(String(sent.url)).toBe(`https://portal.example${STAFF_PASSKEY_CHECK}`);
  });

  it("a new passkey's answer goes to the action, and what the action says comes back", async () => {
    const given: unknown[] = [];
    const { customFetchImpl } = toSetUpAction(async (r) => { given.push(r); return { ok: true }; });
    expect(await (await customFetchImpl("x", { body: JSON.stringify({ response: registration, name: "n" }) })).json()).toEqual({ ok: true });
    await customFetchImpl("x");
    expect(given).toEqual([JSON.parse(JSON.stringify(registration)), null]);
  });

  it("reads an answer, a person who stopped, and a failure apart", () => {
    expect(readCeremony({ data: { ok: false, error: "rejected" } })).toEqual({ kind: "answer", body: { ok: false, error: "rejected" } });
    for (const code of ["AUTH_CANCELLED", "ERROR_CEREMONY_ABORTED"]) expect(readCeremony({ error: { code, status: 400 } })).toEqual({ kind: "cancelled" });
    expect(readCeremony({ error: { status: 429 } })).toEqual({ kind: "failed", status: 429 });
    for (const r of [null, undefined, {}, { data: null }, { data: { verified: true } }]) expect(readCeremony(r)).toEqual({ kind: "failed", status: null });
  });

  it("knows a browser that can't", () => {
    const w = { PublicKeyCredential: class {}, navigator: { credentials: { get: () => null } } };
    expect([passkeysWork(w, "get"), passkeysWork(w, "create"), passkeysWork({}, "get"), passkeysWork({ PublicKeyCredential: class {} }, "get")]).toEqual([true, false, false, false]);
  });
});

describe("reading what a browser sent", () => {
  it("takes a real answer", () => {
    expect(readStaffAssertion(assertion)).toEqual(assertion);
    expect(readStaffRegistration(registration)).toEqual(registration);
    expect(readStaffRegistration({ ...registration, response: { ...registration.response, publicKeyAlgorithm: -7 } })).toMatchObject({ response: { publicKeyAlgorithm: -7 } });
  });

  it.each([null, undefined, 5, "x", [], {}, { ...assertion, type: "password" }, { ...assertion, extra: "field" }, { ...assertion, id: 5 }, { ...assertion, id: "x".repeat(1025) },
    { ...assertion, response: { ...assertion.response, signature: undefined } }, { ...assertion, response: { ...assertion.response, authenticatorData: "not base64!" } },
    { ...assertion, response: { ...assertion.response, more: "x" } }, { ...assertion, response: { ...assertion.response, clientDataJSON: "x".repeat(20_000) } }])("refuses an assertion that isn't one (%#)", (v) => {
    expect(readStaffAssertion(v)).toBeNull();
  });

  it.each([{ transports: "usb" }, { transports: Array(9).fill("usb") }, { transports: ["x".repeat(33)] }, { publicKeyAlgorithm: 1.5 }, { publicKeyAlgorithm: "-7" }, { attestationObject: undefined }, { attestationObject: 5 },
    { more: "x" }])("refuses a registration that isn't one: %j", (bad) => {
    expect(readStaffRegistration({ ...registration, response: { ...registration.response, ...bad } })).toBeNull();
  });

  it("needs the person both present and verified", () => {
    const flags = (f: number) => presentAndVerified(assertionFor(key, "Yw", { ...AT, flags: f }).response.authenticatorData);
    expect([0x05, 0x1d, 0x04, 0x01, 0x00].map(flags)).toEqual([true, true, false, false, false]);
    expect(presentAndVerified("AAAA")).toBe(false);
  });
});
