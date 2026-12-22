import { describe, it, expect } from "vitest";
import { credentialStanding, expiringSecrets, expiryWords, type ExpiringSecret } from "@/lib/auth/secret-expiry";

const now = new Date("2026-11-08T00:00:00Z");
const view = { id: "x", thumbprintSha1: "AB", thumbprintS256: "cd", notAfter: now, createdAt: now };
const s = (key: "staff-microsoft", expires: string | null, readable = true, pending: "none" | "readable" | "unreadable" = "none") =>
  ({ key, config: {}, credentialUpdatedAt: now, expiresAt: expires ? new Date(expires) : null, readable, certificate: null,
    pendingCertificate: pending === "none" ? null : view, pendingReadable: pending === "readable" });

describe("expiringSecrets", () => {
  it("warns from 30 days before expiry, and after", () => {
    expect(expiringSecrets([s("staff-microsoft", "2026-12-09T00:00:00Z")], now)).toHaveLength(0);
    expect(expiringSecrets([s("staff-microsoft", "2026-12-07T00:00:00Z")], now)).toHaveLength(1);
    expect(expiringSecrets([s("staff-microsoft", "2026-11-01T00:00:00Z")], now)).toHaveLength(1);
  });
  it("ignores secrets with no expiry date, and always warns about unreadable ones", () => {
    expect(expiringSecrets([s("staff-microsoft", null)], now)).toHaveLength(0);
    expect(expiringSecrets([s("staff-microsoft", null, false)], now)).toEqual([{ key: "staff-microsoft", expiresAt: null, unreadable: true, pendingCertificate: false }]);
  });
  it("says whether a usable replacement certificate is already pending", () => {
    const soon = "2026-11-20T00:00:00Z";
    expect(expiringSecrets([s("staff-microsoft", soon, true, "readable")], now)[0]!.pendingCertificate).toBe(true);
    expect(expiringSecrets([s("staff-microsoft", soon, true, "unreadable")], now)[0]!.pendingCertificate).toBe(false);
    expect(expiringSecrets([s("staff-microsoft", soon)], now)[0]!.pendingCertificate).toBe(false);
  });
});

describe("expiryWords", () => {
  const expiresAt = new Date("2026-11-20T00:00:00Z");
  const item = (o: Partial<ExpiringSecret> = {}): ExpiringSecret => ({ key: "staff-microsoft", expiresAt, unreadable: false, pendingCertificate: false, ...o });
  const said = (i: ExpiringSecret, mailStops: boolean, at = now) => { const w = expiryWords(i, { mailStops, now: at }); return `${w.before}${w.date ? "<date>" : ""}${w.after}`; };

  it("says to replace the certificate, or to add the replacement that is waiting", () => {
    expect(said(item(), false)).toBe("the certificate expires <date>. Use Replace certificate under Sign-in.");
    expect(said(item({ pendingCertificate: true }), false))
      .toBe("the certificate expires <date>, and a replacement certificate is ready: add it to the app registration, then select Check and switch under Sign-in.");
  });
  it("says the portal's email stops with it, only when mail goes by that certificate", () => {
    expect(said(item(), true)).toBe("the certificate expires <date>, and the portal's email stops with it. Use Replace certificate under Sign-in.");
    expect(said(item({ pendingCertificate: true }), true))
      .toBe("the certificate expires <date>, and the portal's email stops with it. A replacement certificate is ready: add it to the app registration, then select Check and switch under Sign-in.");
    expect(said(item({ key: "parent-microsoft" }), true)).toBe("the certificate expires <date>.");
    expect(said(item({ key: "staff-google" }), true)).toBe("the client secret expires <date>. Create a new one and save it.");
  });
  it("says once it has expired that staff can't sign in with it, and that email has stopped", () => {
    expect(said(item(), false, expiresAt)).toBe("the certificate expired <date>, so staff can't sign in with it. Use Replace certificate under Sign-in.");
    expect(said(item(), true, expiresAt)).toBe("the certificate expired <date>, so staff can't sign in with it, and the portal's email has stopped. Use Replace certificate under Sign-in.");
    expect(said(item({ pendingCertificate: true }), true, expiresAt)).toContain("the portal's email has stopped. A replacement certificate is ready:");
    expect(said(item({ key: "parent-microsoft" }), true, expiresAt)).toBe("the certificate expires <date>.");
  });
  it("says a credential can't be read, with no date", () => {
    expect(said(item({ unreadable: true }), true)).toBe("the certificate's key can't be read with this server's encryption key. Use Replace certificate under Sign-in.");
    expect(said(item({ unreadable: true, pendingCertificate: true }), true)).toContain("encryption key, and a replacement certificate is ready:");
    expect(said(item({ key: "staff-google", unreadable: true }), false)).toBe("the saved secret can't be read with this server's encryption key. Enter it again.");
  });
});

describe("credentialStanding", () => {
  it("is expired once its date has passed, expiring within 30 days, and working otherwise", () => {
    expect(credentialStanding(s("staff-microsoft", "2026-11-07T00:00:00Z"), now)).toBe("expired");
    expect(credentialStanding(s("staff-microsoft", "2026-11-20T00:00:00Z"), now)).toBe("expiring");
    expect(credentialStanding(s("staff-microsoft", "2027-01-20T00:00:00Z"), now)).toBe("working");
    expect(credentialStanding(s("staff-microsoft", null), now)).toBe("working");
    expect(credentialStanding(s("staff-microsoft", null, false), now)).toBe("unreadable");
  });
});
