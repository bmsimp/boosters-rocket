import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PORTAL_SIGNIN_READY } from "@/lib/staff/signin/release";

/**
 * Portal sign-in for staff may be turned on in this release (section 9 of
 * docs/superpowers/specs/2026-12-21-staff-portal-sign-in-design.md), since slice 4 gave somebody who loses their phone a
 * way back. Only an Admin's press turns it on: no migration, no script and no other code writes the setting.
 */
const root = path.resolve(__dirname, "../..");
const code = (f: string) => readFileSync(path.join(root, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const under = (dir: string, ext: RegExp) => readdirSync(path.join(root, dir), { recursive: true }).map(String).filter((f) => ext.test(f)).map((f) => `${dir}/${f.replaceAll("\\", "/")}`);

describe("the release's hold on staff portal sign-in", () => {
  it("is let go: an Admin may turn portal sign-in on in this release", () => { expect(PORTAL_SIGNIN_READY).toBe(true); });

  it("is a constant nothing in an installation can set, and turning on asks it before anything else", () => {
    expect(code("src/lib/staff/signin/release.ts").trim()).toBe("export const PORTAL_SIGNIN_READY: boolean = true;");
    expect(code("src/lib/staff/signin/switch.ts")).toMatch(/export async function turnOnPortalSignin\([^)]*\): Promise<SwitchOutcome> \{\s*if \(!PORTAL_SIGNIN_READY\) return \{ ok: false/);
  });

  it("turns nothing on by itself: only the Admin's press reaches the one function that does, and no update writes the setting", () => {
    const src = under("src", /\.tsx?$/);
    const having = (what: RegExp) => src.filter((f) => what.test(code(f))).sort();
    expect(having(/\bturnOnPortalSignin\b/)).toEqual(["src/app/staff/(app)/settings/sign-in/actions.ts", "src/lib/staff/signin/switch.ts"]);
    // The setting's name is written once, and only the switch and what reads it use it.
    expect(having(/"staff\.portal_signin"/)).toEqual(["src/lib/staff/signin/state.ts"]);
    expect(having(/\bPORTAL_SIGNIN_SETTING\b/)).toEqual(["src/lib/staff/signin/state.ts", "src/lib/staff/signin/switch.ts"]);
    expect(code("src/lib/staff/signin/state.ts")).not.toMatch(/\.(insert|update|delete)\(/);
    for (const f of [...under("drizzle", /\.sql$/), ...under("scripts", /\.(mjs|ts|sh)$/)]) expect(code(f), f).not.toContain("staff.portal_signin");
  });
});
