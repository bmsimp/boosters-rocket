// The Documenso plugin's manifest (docs/superpowers/specs/2026-12-21-signing-design.md, section 5): the signing service
// a club runs itself, for a form that needs its own PDF. Plain data, and functions that load its code only when called:
// it imports none of it. Its settings keep the keys, the address and the permission they had when it was in the core.
import { ACTION_NAMES } from "@/lib/audit/actions";
import type { Plugin, SigningService } from "../types";

const ACTIONS = ["settings.forms.save", "settings.forms.webhook_secret"];
const service = async (): Promise<SigningService> => (await import("@/lib/documenso/service")).documensoService;

export const documenso = {
  key: "documenso",
  kind: "signing",
  name: "Documenso",
  permissions: [{ name: "Settings.Forms.ReadWrite", adminOnly: true, own: true }],
  auditActions: Object.fromEntries(ACTIONS.map((a) => [a, ACTION_NAMES[a]!])),
  tables: [],
  settings: "forms",
  signing: {
    turnOnHint: "Free, but the club needs its own server to run it.",
    does: "Sends each form to sign and tells the portal when it is signed.",
    href: "/staff/settings/forms",
    connectHref: "/staff/settings/forms/setup",
  },
  pages: [
    { path: "/staff/settings/forms", door: "staff", permission: "Settings.Forms.ReadWrite" },
    { path: "/staff/settings/forms/setup", door: "staff", permission: "Settings.Forms.ReadWrite" },
  ],
  // No job of its own: the core's forms jobs ask about open forms and fetch the evidence of signed ones through the slot,
  // as its store job does for a store.
  jobs: [],
  runJobs: async () => [],
  health: async (now) => (await import("./health")).documensoHealthLines(now),
  slots: {
    "settings.status": async () => (await import("./health")).documensoSettingsStatus(),
    "signing.service": {
      ready: async () => (await service()).ready(),
      templates: async () => (await service()).templates(),
      checkTemplate: async (typed, appliesTo) => (await service()).checkTemplate(typed, appliesTo),
      templateHelp: async (appliesTo) => (await service()).templateHelp(appliesTo),
      makeDocument: async (ask, o) => (await service()).makeDocument(ask, o),
      read: async (documentId, o) => (await service()).read(documentId, o),
      withdraw: async (documentId, how, o) => (await service()).withdraw(documentId, how, o),
      evidence: async (documentId, requestId) => (await service()).evidence(documentId, requestId),
      sealAgain: async (documentId) => (await service()).sealAgain!(documentId),
      asked: async () => (await service()).asked!(),
    },
  },
} satisfies Plugin;
