import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { STAFF_DISABLED_PATHS } from "@/lib/auth/staff-auth";

/**
 * One way in for staff portal sign-in (slice 1, issue #312; section 8 of the staff sign-in spec), beside
 * tests/unit/one-way-in.test.ts, which holds the parents' and scans every file for what makes a session. Only
 * finishStaffSignin() makes a portal sign-in's session, only after staffSigninStands() has read everything again does it
 * set the cookie, and the staff instance refuses every other session but Microsoft's or Google's own return.
 */
const root = path.resolve(__dirname, "../..");
const FINISH = "src/lib/auth/staff-signin-finish.ts";
const PLUGIN = "src/lib/auth/staff-passkey-plugin.ts";
const AUTH = "src/lib/auth/staff-auth.ts";
const code = (f: string) => readFileSync(path.join(root, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/.*$/gm, "$1");
const files = readdirSync(path.join(root, "src"), { recursive: true }).map((f) => `src/${String(f).replaceAll("\\", "/")}`).filter((f) => /\.tsx?$/.test(f));
const callers = (name: string) => files.filter((f) => new RegExp(`(?<!function )\\b${name}\\s*\\(`).test(code(f)));

describe("one way in for staff", () => {
  it("only the staff passkey plugin calls the finish, once, and only the finish makes its last check", () => {
    expect(callers("finishStaffSignin")).toEqual([PLUGIN]);
    expect(code(PLUGIN).match(/\bfinishStaffSignin\s*\(/g)).toHaveLength(1);
    expect(callers("staffSigninStands")).toEqual([FINISH]);
    for (const check of ["checkStaffPasskey", "checkStaffPassword", "checkStaffSecondStep"]) expect(callers(check), check).toEqual([PLUGIN]);
  });

  it("a right password only sets the waiting step: the finish follows a passkey or a second step alone", () => {
    const s = code(PLUGIN);
    const password = s.slice(s.indexOf("staffPortalPasswordCheck:"), s.indexOf("staffPortalCodeCheck:"));
    expect(password).toContain("setStaffStep(");
    expect(password).not.toMatch(/finish/i);
    expect(callers("setStaffStep")).toEqual([PLUGIN]);
    expect(s.match(/\bfinishWith\s*\(\s*ctx,\s*r\.proof/g)).toHaveLength(2);
    // No code is ever emailed to staff, and no device is remembered.
    for (const f of files.filter((x) => x.startsWith("src/lib/staff/signin/") && !x.endsWith("/links.ts"))) expect(code(f), f).not.toMatch(/sendMail|mail\/messages|[Dd]evice_?[Tt]oken/);
  });

  it("showing it's you again on Your account makes no session and calls neither the finish nor the door's checks", () => {
    for (const f of ["src/lib/staff/signin/proof.ts", "src/lib/staff/signin/account.ts", "src/lib/staff/signin/account-app.ts", "src/app/staff/(app)/account/signin-actions.ts"]) {
      expect(code(f), f).not.toMatch(/\b(finishStaffSignin|staffSigninStands|setStaffStep|createSession|setSessionCookie|session_token)\b/);
    }
    // The time on the session is written by the proof alone, on the asking session alone.
    expect(files.filter((f) => /\bprovedAt\s*:/.test(code(f)))).toEqual(["src/lib/db/schema.ts", "src/lib/staff/signin/proof.ts"]);
  });

  it("no way back signs anybody in: a password reset, an Admin's reset, an Admin let back in from setup; nor does a new club's first Admin's set-up", () => {
    for (const f of ["reset-request", "reset-password", "admin-reset", "back-in", "first-admin", "new-password", "setup"].map((m) => `src/lib/staff/signin/${m}.ts`).concat("src/app/setup/back-in/actions.ts", "src/app/setup/first-admin-actions.ts", "src/app/staff/sign-in/actions.ts")) {
      expect(code(f), f).not.toMatch(/\b(finishStaffSignin|staffSigninStands|setStaffStep|createSession|setSessionCookie|session_token)\b/);
    }
  });

  it("nothing else writes a staff session", () => {
    const writes = files.filter((f) => /\.insert\(\s*(?:[\w$]+\.)*staffAuthSession\b|insert\s+into\s+(?:"?staff_auth_session\b|\$\{\s*(?:[\w$]+\.)*staffAuthSession)/i.test(code(f)));
    expect(writes).toEqual([]);
  });

  it("the finish makes the session, reads everything again, deletes it unless that stands, and sets the cookie last", () => {
    const s = code(FINISH);
    const body = s.slice(s.indexOf("export async function finishStaffSignin("));
    const steps = ["findUserById(", "createSession(", "staffSigninStands(", "deleteSession(", "if (!stands) return false", "setSessionCookie("].map((x) => body.indexOf(x));
    expect(steps.every((i) => i > -1)).toBe(true);
    expect([...steps].sort((a, b) => a - b)).toEqual(steps);
    expect(body).toMatch(/finally\s*\{\s*if\s*\(\s*!stands\s*\)\s*await\s+ctx\.context\.internalAdapter\.deleteSession/);
    // Its scope, which the instance's guard asks about, is entered here alone, around the session's making alone.
    expect(s.match(/\bfinishing\.run\s*\(/g)).toHaveLength(1);
    expect(body).toMatch(/finishing\.run\(\s*true,\s*\(\)\s*=>\s*ctx\.context\.internalAdapter\.createSession\(\s*user\.id\s*\)\s*\)/);
    expect(s).toMatch(/^const finishing = /m);
  });

  it("the staff instance asks the guard for every session, has these two plugins alone, and links no accounts", () => {
    const s = code(AUTH);
    expect(s).toMatch(/create:\s*\{\s*before:\s*async\s*\(session,\s*ctx\)\s*=>\s*\(\(await mayMakeStaffSession\(session\.userId,\s*ctx\)\)\s*\?\s*undefined\s*:\s*false\)/);
    expect([...s.matchAll(/\bplugins\s*:\s*\[([^\]]*)\]/g)].map((m) => m[1]!.trim())).toEqual(["staffPasskeyPlugin(), staffPasskeys()"]);
    expect(s).toMatch(/accountLinking:\s*\{\s*enabled:\s*false\s*\}/);
    expect(STAFF_DISABLED_PATHS).toEqual(expect.arrayContaining(["/passkey/verify-authentication", "/passkey/verify-registration", "/passkey/delete-passkey", "/passkey/update-passkey",
      "/passkey/list-user-passkeys", "/link-social", "/unlink-account", "/sign-in/email", "/sign-up/email"]));
  });

  it("shares with the parents only what section 8 of the spec names, and the parents' door uses none of the staff's", () => {
    const imports = (f: string) => [...code(f).matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]!);
    const staffSide = files.filter((f) => f.startsWith("src/lib/staff/signin/") || f.startsWith("src/app/staff/sign-in/") || f.startsWith("src/app/staff/(app)/account/signin-") || f.startsWith("src/app/setup/back-in/") || f.startsWith("src/app/setup/first-admin-") || /^src\/lib\/auth\/staff-/.test(f));
    expect(staffSide.length).toBeGreaterThan(10);
    const shared = [...new Set(staffSide.flatMap(imports).filter((m) => m.includes("/parents/") || /\/(parent-|finish-scope|passkey-check)/.test(m) || m === "./passkey-check"))];
    // The password rule, the breach check, the app's code matching, backup codes' making, the rate limiter, and the QR
    // code's drawing, which takes a string and answers a picture (issue #405).
    expect(shared.sort()).toEqual(["authenticator-qr", "backup-codes", "breach-check", "password-rule", "rate-limit", "totp"].map((m) => `@/lib/parents/${m}`));
    // The parents' own hash of a backup code is theirs: a staff code is hashed under the staff door's purpose.
    for (const f of staffSide) expect(code(f), f).not.toMatch(/\bhashBackupCode\b/);
    const parentSide = files.filter((f) => f.startsWith("src/lib/parents/") || f.startsWith("src/app/sign-in/") || f.startsWith("src/app/(parent)/") || /^src\/lib\/auth\/parent-/.test(f));
    expect(parentSide.filter((f) => imports(f).some((m) => /staff\/signin\/|\/staff-(auth|passkey|signin)/.test(m)))).toEqual([]);
  });
});
