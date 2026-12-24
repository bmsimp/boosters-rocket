import { describe, it, expect, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));

import { guardOf } from "@/lib/guards";

const root = path.resolve(__dirname, "../..");

// True when the first statement of the source is a "use server" directive (single or double quotes),
// ignoring leading whitespace, a BOM and comments.
const startsWithUseServer = (source: string): boolean => {
  const body = source.replace(/^﻿/, "").replace(/^(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/, "");
  return /^(["'])use server\1/.test(body);
};

// Every .ts/.tsx file under src/ whose first statement is "use server", wherever it lives and whatever it is named.
const serverActionModules = (): string[] =>
  readdirSync(path.join(root, "src"), { recursive: true })
    .map((f) => String(f).replaceAll("\\", "/"))
    .filter((f) => /\.tsx?$/.test(f))
    .map((f) => `src/${f}`)
    .filter((f) => startsWithUseServer(readFileSync(path.join(root, f), "utf8")));

const modules = serverActionModules();
// A plugin's staff actions live in its folder (slice P7 of the accounting plugin spec): staff actions, held as those under src/app/staff are.
const staffModules = modules.filter((f) => (f.startsWith("src/app/staff/") && !f.startsWith("src/app/staff/sign-in/")) || (f.startsWith("src/plugins/") && !f.includes("/parent/")));
const parentModules = modules.filter((f) => f.startsWith("src/app/(parent)/"));
/** The plugin a server action module belongs to: it lives in the plugin's folder, or imports the plugin's own code. */
const pluginOf = (file: string): string | null => {
  const inFolder = /^src\/plugins\/([a-z0-9-]+)\//.exec(file)?.[1];
  if (inFolder) return inFolder;
  return /from\s+["']@\/plugins\/([a-z0-9-]+)\//.exec(readFileSync(path.join(root, file), "utf8"))?.[1] ?? null;
};
const pluginModules = modules.filter((f) => pluginOf(f) !== null);
const setupModules = modules.filter((f) => f.startsWith("src/app/setup/"));
const otherModules = modules.filter((f) => !staffModules.includes(f) && !parentModules.includes(f) && !setupModules.includes(f));
/** The parents' one file whose actions are taken before sign-in, with no session: the form of a set-up or reset link. */
const BEFORE_SIGN_IN_FILE = "src/app/sign-in/password-actions.ts";
/** The staff door's one such file: the passkey a staff set-up link adds (issue #312). */
const STAFF_BEFORE_SIGN_IN_FILE = "src/app/staff/sign-in/actions.ts";
/** The public shop's, for anyone with no sign-in (docs/superpowers/specs/2026-12-22-public-shop-design.md, section 4: a named decision). */
const SHOP_FILE = "src/app/shop/actions.ts";
/** The one file whose actions an enrolling session takes (Strict's /one-more-step, the sign-in release's slice SI-10a). */
const ENROLMENT_FILE = "src/app/one-more-step/actions.ts";

const exportedFunctions = async (file: string) => {
  const mod = await import(path.join(root, file));
  return Object.entries(mod).filter(([, v]) => typeof v === "function") as [string, (...a: never[]) => unknown][];
};

describe("every server action is guarded (spec §7, §12)", () => {
  it("finds the server action modules", () => {
    expect(staffModules.length).toBeGreaterThan(0);
  });

  it("recognizes the directive in either quote style", () => {
    expect(startsWithUseServer(`"use server";\nexport async function a() {}`)).toBe(true);
    expect(startsWithUseServer(`// note\n'use server'\nexport async function a() {}`)).toBe(true);
    expect(startsWithUseServer(`import x from "y";\n"use server";`)).toBe(false);
  });

  it.each(staffModules)("%s exports only staffAction-wrapped functions with a permission", async (file) => {
    for (const [name, value] of await exportedFunctions(file)) {
      const g = guardOf(value);
      expect(g, `${file} → ${name} is not wrapped in staffAction`).toBeDefined();
      expect(g?.door, `${file} → ${name}`).toBe("staff");
      // staffSelfAction: a staff member's own record only (src/lib/guards.ts), in place of a permission.
      // healthReaderAction: only the readers an Admin named, in the one file of their pages' actions.
      const reader = file === "src/app/staff/(app)/student-health/actions.ts" && g?.healthReader;
      expect(reader || (g?.permission ?? g?.self), `${file} → ${name} declares no permission`).toBeTruthy();
    }
  });

  // A plugin's actions (stage 5's slice P9): every one in its folder, or in a file that reaches its code, is refused while
  // the plugin is off (pluginAction(), pluginParentAction()), as its pages answer Not found.
  it.each(pluginModules)("%s exports only actions of its plugin, refused while it is off", async (file) => {
    const key = pluginOf(file);
    for (const [name, value] of await exportedFunctions(file)) {
      expect(guardOf(value)?.plugin, `${file} → ${name} is not wrapped in pluginAction("${key}", ...)`).toBe(key);
    }
  });

  it("finds QuickBooks' actions, the parent's buy-out presses among them", () => {
    expect(pluginModules).toEqual(expect.arrayContaining(["src/app/(parent)/volunteer/pay-instead/actions.ts", "src/app/staff/(app)/settings/quickbooks/actions.ts",
      "src/app/staff/(app)/links/actions.ts", "src/plugins/quickbooks/families/write-actions.ts"]));
  });

  it.each(parentModules.length ? parentModules : ["(none yet)"])("%s exports only parentAction-wrapped functions", async (file) => {
    if (file === "(none yet)") return;
    for (const [name, value] of await exportedFunctions(file)) {
      expect(guardOf(value)?.door, `${file} → ${name} is not wrapped in parentAction`).toBe("parent");
    }
  });

  it.each(setupModules.length ? setupModules : ["(none yet)"])("%s exports only setup-guarded functions", async (file) => {
    if (file === "(none yet)") return;
    for (const [name, value] of await exportedFunctions(file)) {
      const door = guardOf(value)?.door;
      if (name === "unlockSetupAction") expect(door, `${file} → ${name}`).toBe("setup-unlock");
      else expect(door, `${file} → ${name} is not wrapped in setupAction`).toBe("setup");
    }
  });

  it.each(otherModules.length ? otherModules : ["(none)"])("%s (use server elsewhere) exports only guarded functions", async (file) => {
    if (file === "(none)") return;
    for (const [name, value] of await exportedFunctions(file)) {
      const g = guardOf(value);
      expect(g, `${file} → ${name} is guarded by neither staffAction nor parentAction`).toBeDefined();
      if (g?.door === "staff") expect(g.permission, `${file} → ${name} declares no permission`).toBeTruthy();
      // An action with no session at all (beforeSignInAction, src/lib/guards.ts) is allowed in these three files, one a door and
      // the public shop's: its guard is the link it is given, or the shop's limits. A new one is a decision, with the checklist in AGENTS.md ("Page or action before sign-in").
      if (g?.door === "before-sign-in") expect(file, `${file} → ${name} uses beforeSignInAction outside ${BEFORE_SIGN_IN_FILE}, ${STAFF_BEFORE_SIGN_IN_FILE} and ${SHOP_FILE}`).toMatch(/^src\/app\/(sign-in\/password-actions|staff\/sign-in\/actions|shop\/actions)\.ts$/);
      // An enrolling session's action (enrolmentAction, src/lib/guards.ts) is allowed in this one file: it reaches only
      // the setting up of a first second factor. A new one is a decision.
      if (g?.door === "enrolment") expect(file, `${file} → ${name} uses enrolmentAction outside ${ENROLMENT_FILE}`).toBe(ENROLMENT_FILE);
    }
  });

  it("finds the enrolment's actions, guarded as such, and the enrolment door nowhere else", async () => {
    expect(otherModules).toContain(ENROLMENT_FILE);
    const exported = await exportedFunctions(ENROLMENT_FILE);
    // Setting up an authenticator app, in two presses; a passkey is added through the door's own /portal-passkey/add.
    expect(exported.map(([name]) => name).sort()).toEqual(["confirmEnrolmentAppAction", "startEnrolmentAppAction"]);
    for (const [, value] of exported) expect(guardOf(value)?.door).toBe("enrolment");
    for (const file of modules.filter((f) => f !== ENROLMENT_FILE)) {
      for (const [name, value] of await exportedFunctions(file)) expect(guardOf(value)?.door, `${file} → ${name}`).not.toBe("enrolment");
    }
  });

  it("finds the actions taken before sign-in, guarded as such", async () => {
    expect(otherModules).toContain(BEFORE_SIGN_IN_FILE);
    const exported = await exportedFunctions(BEFORE_SIGN_IN_FILE);
    // A link's form (slice SI-2), and the page that mails a set-up or reset link (slice SI-3a); and the link of a new
    // sign-in email staff asked for (issue #192).
    expect(exported.map(([name]) => name).sort()).toEqual(["askPasswordLinkAction", "askToRegisterAction", "choosePasswordAction", "confirmEmailLinkAction", "sendRegistrationAction", "stopMessageEmailsAction"]);
    for (const [, value] of exported) expect(guardOf(value)?.door).toBe("before-sign-in");
    const staff = await exportedFunctions(STAFF_BEFORE_SIGN_IN_FILE);
    expect(staff.map(([name, value]) => [name, guardOf(value)?.door])).toEqual(["addStaffPasskeyAction", "chooseStaffPasswordAction", "finishStaffPasswordAction", "askStaffResetAction", "resetStaffPasswordAction"].map((name) => [name, "before-sign-in"]));
    // The public shop (docs/superpowers/specs/2026-12-22-public-shop-design.md): price the bag, check it out, and Check again.
    const shop = await exportedFunctions(SHOP_FILE);
    expect(shop.map(([name, value]) => [name, guardOf(value)?.door]).sort()).toEqual(["checkShopOrderAction", "checkoutShopAction", "priceShopBagAction"].map((name) => [name, "before-sign-in"]));
  });
});
