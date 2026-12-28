import { describe, expect, it, vi } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { is } from "drizzle-orm";

vi.mock("server-only", () => ({}));

import * as schema from "@/lib/db/schema";
import { ACTION_NAMES } from "@/lib/audit/actions";
import { ADMIN_ONLY, isPermission } from "@/lib/permissions/registry";
import { PERMISSION_AREAS, PERMISSION_WORDS } from "@/lib/permissions/words";
import { SETTINGS_ITEMS } from "@/app/staff/(app)/settings/sections";
import { INSTALLED } from "@/plugins";
import { ACCOUNTING_ABILITIES, type Plugin } from "@/plugins/types";
import type { Permission } from "@/lib/permissions/registry";

// Every installed plugin's manifest against what exists (docs/superpowers/specs/2026-11-28-accounting-plugin-design.md,
// section 8): its permissions have words and an area, its actions have words, its pages and jobs exist, and every table
// has one owner, the core or exactly one plugin, with no core table pointing into a plugin's.

const ROOT = path.resolve(__dirname, "../..");

/** The core's tables: the portal with nothing added. A new table is added here or to one plugin's `tables`. */
const CORE_TABLES = [
  "setting", "club_logo", "auth_provider", "provider_certificate", "staff_user", "staff_auth_user", "staff_auth_session", "staff_auth_account", "staff_auth_verification", "staff_auth_passkey", "staff_signin_token", "staff_authenticator", "staff_backup_code", "role", "role_rule", "role_assignment", "audit_log", "job_run", "rate_limit_event",
  "parent", "family", "student", "guardian", "guardian_request", "registration", "registration_ask", "registration_student", "signin_code", "parent_signin_token", "parent_device", "parent_authenticator", "parent_backup_code", "parent_email_change",
  "parent_auth_user", "parent_auth_session", "parent_auth_account", "parent_auth_verification", "parent_auth_passkey", "parent_connected_account",
  "season", "season_step", "requirement", "requirement_cover", "requirement_cover_group", "requirement_progress", "requirement_answer", "requirement_reminder", "dues_payment", "dues_payment_line", "dues_payment_mail",
  "volunteer_event", "volunteer_shift", "volunteer_shift_requirement", "volunteer_signup", "volunteer_waitlist", "volunteer_credit", "volunteer_reminder",
  "form_version", "form_signature", "signature_request", "signature_consent", "signed_form_evidence", "signed_form_file", "signed_form_copy", "form_reminder_claim", "form_reminder_round", "form_withdrawal",
  "message", "message_group", "message_version", "message_file", "message_version_file", "message_read", "message_mail", "message_scheduled", "message_scheduled_group", "club_file", "club_file_group",
  "backup_request", "backup_file", "email_template_version",
  "club_event", "club_group", "club_group_member", "club_event_group", "calendar_feed", "calendar_mail",
  "lent_item", "lent_piece", "lent_loan",
  "fundraiser", "fundraising_credit", "fundraising_use",
  "student_health", "health_reader", "health_sheet", "event_absence", "event_attendance", "absence_mail",
  "push_subscription", "push_send",
  // The portal's one registration with Boosters Rocket Connect, whatever it connects through the relay (src/lib/connect/):
  // QuickBooks' until it moved into the core, under the name it had, so no club registers again.
  "qbo_relay",
  // The club store's own tables, whichever store the club chose (docs/superpowers/specs/2026-11-29-store-plugin-design.md).
  "store_item", "store_option", "store_photo", "store_bag_line", "store_bag_code", "store_code", "store_code_item", "store_order", "store_order_line", "store_order_address", "store_buyer", "store_receipt_mail", "store_order_mail",
];

const tables: PgTable[] = (Object.values(schema) as unknown[]).filter((t): t is PgTable => is(t, PgTable));
const nameOf = (t: PgTable) => getTableConfig(t).name;

function filesIn(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(path.join(ROOT, dir))) {
    const rel = `${dir}/${name}`;
    if (statSync(path.join(ROOT, rel)).isDirectory()) out.push(...filesIn(rel));
    else if (/\.(ts|tsx)$/.test(name)) out.push(rel);
  }
  return out;
}

/** The pages accounting plugins share, each drawn by a slot of the one that is on (issue #355): guarded by address, not by one plugin's key. */
const BOOKS_PAGES = ["/staff/balances", "/staff/links"];

/** The route folder under src/app for an address: "/staff/links" is src/app/staff/(app)/links, "/payments" src/app/(parent)/payments. */
function pageFile(p: string): string | null {
  const roots = p.startsWith("/staff/") ? ["src/app/staff/(app)", "src/app/staff"] : ["src/app/(parent)", "src/app"];
  const rest = p.startsWith("/staff/") ? p.slice("/staff".length) : p;
  for (const r of roots) { const f = `${r}${rest}/page.tsx`; if (existsSync(path.join(ROOT, f))) return f; }
  return null;
}

describe.each(INSTALLED.map((p) => [p.key, p] as const))("the %s plugin's manifest", (_key, plugin) => {
  it("has its permissions in the registry, each with words, Admin-only as the registry says, and an area where a role can be given it", () => {
    expect(plugin.permissions.length).toBeGreaterThan(0);
    for (const p of plugin.permissions) {
      expect(isPermission(p.name), p.name).toBe(true);
      expect(PERMISSION_WORDS[p.name], `${p.name} has no words`).toBeTruthy();
      // An Admin-only permission is on no role's checklist, so it has no area there.
      expect(PERMISSION_AREAS.some((a) => a.permissions.includes(p.name)), `${p.name}: an area`).toBe(!p.adminOnly);
      expect(ADMIN_ONLY.includes(p.name), `${p.name}: Admin-only`).toBe(p.adminOnly);
    }
  });

  it("gives every action it brings words, the words ACTION_NAMES shows", () => {
    expect(Object.keys(plugin.auditActions).length).toBeGreaterThan(0);
    for (const [action, words] of Object.entries(plugin.auditActions)) {
      expect(words, action).toBeTruthy();
      expect(ACTION_NAMES[action], action).toBe(words);
    }
  });

  it("names pages and route folders that exist, each with a permission of the registry or none", () => {
    for (const p of plugin.pages) {
      expect(pageFile(p.path), `${p.path} has no page.tsx`).not.toBeNull();
      if (p.permission !== null) expect(isPermission(p.permission), p.permission).toBe(true);
      const source = readFileSync(path.join(ROOT, pageFile(p.path)!), "utf8");
      // A staff page's guard is requirePluginPage() with the plugin's key and the permission the manifest names (slice P3):
      // Not found while the plugin is off. tests/integration/page-guards.test.ts reads the call itself.
      if (p.door === "staff" && BOOKS_PAGES.includes(p.path)) {
        expect(plugin.kind, p.path).toBe("accounting");
        expect(source, p.path).toContain(p.permission === null ? `requireBooksPage("${p.path}")` : `requireBooksPage("${p.path}", "${p.permission}")`);
      } else if (p.door === "staff") expect(source, p.path).toContain(p.permission === null ? `requirePluginPage("${plugin.key}")` : `requirePluginPage("${plugin.key}", "${p.permission}")`);
    }
  });

  it("names jobs the worker records runs under", () => {
    const sources = [...filesIn("src/lib"), ...filesIn("src/plugins")].map((f) => readFileSync(path.join(ROOT, f), "utf8")).join("\n");
    for (const j of plugin.jobs) expect(sources, j.name).toContain(`"${j.name}"`);
  });

  it("offers in the staff menu only pages it names, each with permissions of the registry", () => {
    for (const m of plugin.slots["staff.menu"] ?? []) {
      expect(plugin.pages.some((p) => p.path === m.href && p.door === "staff"), m.href).toBe(true);
      const guard = plugin.pages.find((p) => p.path === m.href)!.permission;
      // Offered only to someone the page lets in: its guard's permission is among those the entry needs.
      if (guard !== null) expect(m.needs, m.href).toContain(guard);
      for (const n of m.needs) expect(isPermission(n), n).toBe(true);
      expect(m.about, m.href).toBeTruthy();
    }
  });

  it("is an item of Settings: a row of the Integrations page, or for a store plugin, Store settings, where its Connect step is drawn", () => {
    const item = SETTINGS_ITEMS.find((i) => i.key === plugin.settings);
    if (plugin.kind === "store" && item?.key === "store") return;
    expect(item?.kind).toBe("integration");
  });

  it("declares nouns and known abilities when it keeps the books", () => {
    if (plugin.kind !== "accounting") return;
    expect(plugin.nouns?.books).toBeTruthy();
    for (const a of plugin.abilities ?? []) expect(ACCOUNTING_ABILITIES).toContain(a);
  });

  it("is offered in setup and on Integrations with its own words and a mark the portal serves, when it keeps the books", () => {
    if (plugin.kind !== "accounting") { expect(plugin.offer).toBeUndefined(); return; }
    const o = plugin.offer!;
    for (const words of [o.setupHint, o.turnOnHint, o.does]) expect(words).toBeTruthy();
    expect(existsSync(path.join(ROOT, "public", o.logo.src)), o.logo.src).toBe(true);
    for (const href of [o.href, o.connectHref]) expect(plugin.pages.some((p) => p.path === href && p.door === "staff"), href).toBe(true);
  });

  it("is offered on Integrations with its own words, and fills the signing slot, when it is a signing service", () => {
    if (plugin.kind !== "signing") { expect(plugin.signing).toBeUndefined(); expect(plugin.slots["signing.service"]).toBeUndefined(); return; }
    const o = plugin.signing!;
    for (const words of [o.turnOnHint, o.does]) expect(words).toBeTruthy();
    for (const href of [o.href, o.connectHref]) expect(plugin.pages.some((p) => p.path === href && p.door === "staff"), href).toBe(true);
    expect(plugin.slots["signing.service"]).toBeDefined();
  });

  it("is offered on Integrations with its own words when it is of kind integration", () => {
    if (plugin.kind !== "integration") { expect(plugin.integration).toBeUndefined(); return; }
    const o = plugin.integration!;
    for (const words of [o.inWords, o.turnOnHint, o.does, o.offWords]) expect(words).toBeTruthy();
    expect(plugin.pages.some((p) => p.path === o.href && p.door === "staff"), o.href).toBe(true);
    expect(plugin.slots["settings.status"]).toBeDefined();
  });

  it("says how a family is added and how one is changed, or neither", () => {
    // familiesByHand() (src/plugins/index.ts) reads the first for both.
    expect(Boolean(plugin.slots["families.howToAdd"])).toBe(Boolean(plugin.slots["families.howToChange"]));
  });

  it("fills the slot of each shared page it names", () => {
    if (plugin.kind !== "accounting") return;
    const slots = { "/staff/balances": "staff.balances", "/staff/links": "staff.links", "/payments": "parent.payments" } as const;
    for (const [page, slot] of Object.entries(slots)) expect(Boolean(plugin.slots[slot as keyof typeof plugin.slots]), page).toBe(plugin.pages.some((p) => p.path === page));
  });
});

describe("permissions", () => {
  // A plugin's own permission is left off the roles checklist while it is off (permissionsHiddenWhileOff()): so one
  // plugin alone brings it, and no other names it as a core permission it uses. Accounting plugins alone share two, for
  // the pages they share (issue #355): one of them is on at a time, and each brings them as its own.
  const SHARED_BY_ACCOUNTING = ["Finance.Balance.Read", "Accounting.Link.ReadWrite"];
  const sharedWrongly = (plugins: readonly Pick<Plugin, "key" | "kind" | "permissions">[]) => {
    const named = new Map<string, { key: string; kind: string; own: boolean }[]>();
    for (const p of plugins) for (const x of p.permissions) named.set(x.name, [...(named.get(x.name) ?? []), { key: p.key, kind: p.kind, own: x.own }]);
    return [...named].filter(([n, by]) => by.length > 1 && by.some((b) => b.own)
      && !(SHARED_BY_ACCOUNTING.includes(n) && by.every((b) => b.own && b.kind === "accounting"))).map(([n, by]) => `${n}: ${by.map((b) => b.key).join(", ")}`);
  };
  it("brought of a plugin's own are named by that plugin alone, but the two accounting plugins share", () => {
    expect(sharedWrongly(INSTALLED)).toEqual([]);
    const named = (key: string, kind: Plugin["kind"], name: Permission, own = true) => ({ key, kind, permissions: [{ name, adminOnly: false, own }] });
    expect(sharedWrongly([...INSTALLED, named("other", "accounting", "Finance.Balance.Read"), named("other", "accounting", "Accounting.Link.ReadWrite")])).toEqual([]);
    expect(sharedWrongly([...INSTALLED, named("shop", "store", "Finance.Balance.Read")])).toEqual(["Finance.Balance.Read: quickbooks, shop"]);
    expect(sharedWrongly([...INSTALLED, named("other", "accounting", "Finance.Balance.Read", false)])).toEqual(["Finance.Balance.Read: quickbooks, other"]);
    expect(sharedWrongly([...INSTALLED, named("other", "accounting", "Settings.QuickBooks.ReadWrite")])).toEqual(["Settings.QuickBooks.ReadWrite: quickbooks, other"]);
  });
});

describe("tables", () => {
  const all = tables.map(nameOf);

  it("each have one owner: the core, or exactly one plugin", () => {
    const owners = new Map<string, string[]>();
    for (const t of CORE_TABLES) owners.set(t, [...(owners.get(t) ?? []), "core"]);
    for (const p of INSTALLED) for (const t of p.tables) owners.set(t, [...(owners.get(t) ?? []), p.key]);
    const unowned = all.filter((t) => !owners.has(t));
    expect(unowned, "Add each table to CORE_TABLES here or to one plugin's `tables`").toEqual([]);
    const twice = [...owners].filter(([, o]) => o.length > 1).map(([t, o]) => `${t}: ${o.join(", ")}`);
    expect(twice).toEqual([]);
    const missing = [...owners.keys()].filter((t) => !all.includes(t));
    expect(missing, "These are named as owned but are no table of the schema").toEqual([]);
  });

  it("of the core never point into a plugin's (a plugin's may point at the core's)", () => {
    const plugins = new Set(INSTALLED.flatMap((p) => p.tables));
    const into = tables.filter((t) => CORE_TABLES.includes(nameOf(t))).flatMap((t) => getTableConfig(t).foreignKeys
      .map((fk) => nameOf(fk.reference().foreignTable)).filter((to) => plugins.has(to)).map((to) => `${nameOf(t)} -> ${to}`));
    expect(into).toEqual([]);
  });
});
