import { INSTALLED } from "@/plugins";
import type { Plugin } from "@/plugins/types";

/**
 * A second accounting plugin that only reads its books (issue #355, the Xero spec's section 5): it names the pages
 * accounting plugins share and fills their slots, and none that adds, changes, links or sends. Only tests know it:
 * installTestBooks() puts it in the plugin list, and removeTestBooks() takes it out again.
 */
export const testBooks: Plugin = {
  key: "test-books",
  kind: "accounting",
  name: "Test Books Online",
  nouns: { books: "Test Books", customer: "contact", customers: "contacts" },
  abilities: [],
  offer: {
    logo: { src: "/integrations/google.svg", size: 20 },
    setupHint: "Test Books' own setup words.", turnOnHint: "Test Books' own turn-on words.", does: "Test Books' own row.",
    href: "/staff/settings/test-books", connectHref: "/staff/settings/test-books/setup",
  },
  permissions: [{ name: "Finance.Balance.Read", adminOnly: false, own: true }, { name: "Accounting.Link.ReadWrite", adminOnly: false, own: true }],
  auditActions: {},
  tables: [],
  settings: null,
  pages: [
    { path: "/staff/money", door: "staff", permission: null },
    { path: "/staff/balances", door: "staff", permission: "Finance.Balance.Read" },
    { path: "/payments", door: "parent", permission: null },
  ],
  jobs: [],
  runJobs: async () => [],
  health: async () => [],
  on: { canTurnOff: async () => [], paidAsLastRead: async () => [], turnOff: async () => ({ ok: true, company: null, after: async () => undefined }) },
  slots: {
    "staff.menu": [{ group: "Money", href: "/staff/balances", label: "Balances", about: "What each family owes.", needs: ["Finance.Balance.Read"] }],
    "staff.balances": async ({ ctx }) => `Balances from Test Books for ${ctx.email}`,
    "parent.payments": async (ctx) => `Payments from Test Books for ${String(ctx.familyId)}`,
  },
};

export const installTestBooks = (): void => { (INSTALLED as Plugin[]).push(testBooks); };
export const removeTestBooks = (): void => { const list = INSTALLED as Plugin[]; const at = list.indexOf(testBooks); if (at >= 0) list.splice(at, 1); };
