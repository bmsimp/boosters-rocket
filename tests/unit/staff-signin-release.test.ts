import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PORTAL_SIGNIN_READY } from "@/lib/staff/signin/release";

/**
 * Portal sign-in for staff can't be turned on in a released version until slice 4 is in (section 9 of
 * docs/superpowers/specs/2026-12-21-staff-portal-sign-in-design.md): until then somebody who loses their phone has no
 * way back. The slice that adds the way back changes the constant and this test together.
 */
describe("the release's hold on staff portal sign-in", () => {
  it("is on: this release can't turn portal sign-in on", () => { expect(PORTAL_SIGNIN_READY).toBe(false); });

  it("is a constant nothing in an installation can set, and turning on asks it before anything else", () => {
    const code = (f: string) => readFileSync(path.resolve(__dirname, "../..", f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(code("src/lib/staff/signin/release.ts").trim()).toBe("export const PORTAL_SIGNIN_READY: boolean = false;");
    expect(code("src/lib/staff/signin/switch.ts")).toMatch(/export async function turnOnPortalSignin\([^)]*\): Promise<SwitchOutcome> \{\s*if \(!PORTAL_SIGNIN_READY\) return \{ ok: false/);
  });
});
