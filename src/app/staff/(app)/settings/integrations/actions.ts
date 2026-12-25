"use server";
import { revalidatePath } from "next/cache";
import { staffAction } from "@/lib/guards";
import { saveHowFamiliesPay, type HowSaved } from "@/lib/dues/set-service";
import { PAYMENTS_PERMISSION } from "@/lib/settings/payments";
import { accountingPlugins, integrationPlugins, signingPlugins } from "@/plugins";
import { TURN_ON_PERMISSION, turnOnAccounting } from "@/lib/settings/turn-on";
import { TURN_OFF_PERMISSION, turnOffAccounting } from "@/lib/settings/turn-off";
import { turnOffIntegration, turnOnIntegration } from "@/lib/settings/turn-integration";
import { turnOffSigning, turnOffSigningAnyway, turnOnSigning } from "@/lib/settings/turn-signing";

type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const NOT_FROM_PAGE: { ok: false; errors: string[] } = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };

/**
 * How families pay while no accounting system is on (the online dues spec, section 3): whether payments are tracked by
 * hand, the service families pay on, or "none", the online fee as typed, and whether its tick was made. Anything else,
 * or a press while an accounting system is on (its books meet payments then), is refused, and a refusal saves no part of it.
 */
export const saveHowFamiliesPayAction = staffAction(PAYMENTS_PERMISSION, async (ctx, how: unknown): Promise<HowSaved> => {
  if (typeof how !== "object" || how === null) return NOT_FROM_PAGE;
  const { tracking, service, fee, ticked } = how as Record<string, unknown>;
  if ((tracking !== "byHand" && tracking !== "none") || typeof service !== "string" || service.length > 64 || typeof fee !== "string" || fee.length > 40 || typeof ticked !== "boolean") return NOT_FROM_PAGE;
  const r = await saveHowFamiliesPay({ tracking, service, fee, ticked }, { actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip, permission: PAYMENTS_PERMISSION });
  // Parents' season pages and the staff season pages read it.
  if (r.ok) revalidatePath("/", "layout");
  return r;
});

/**
 * Turns an installed accounting system on, Admin only. The page sends its key; anything
 * else is refused. The person is then sent to its setup to connect (the button does, with `next`).
 */
export const turnOnAccountingAction = staffAction(TURN_ON_PERMISSION, async (ctx, key: unknown): Promise<Done & { next?: string }> => {
  const plugin = accountingPlugins().find((p) => p.key === key);
  if (!plugin) return NOT_FROM_PAGE;
  const r = await turnOnAccounting(plugin.key, { actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip });
  if (!r.ok) return r;
  revalidatePath("/", "layout");
  return { ok: true, message: `${plugin.name} is on. Connect it next.`, next: plugin.offer.connectHref };
});

/**
 * Turns the accounting system off (stage 5's slice P9), Admin only, from its own page's dialog: `key`, the plugin's;
 * `payments`, the dialog's choice, one of the two words (the dialog can't be confirmed without one); `ack`, "yes" when
 * the dialog's box was ticked (through Boosters Rocket, Disconnect's acknowledgement), and `drawnFor`, the app the page
 * was drawn for. Anything else is refused. Refused too, in words, while anything is half done. Once off, its page
 * answers Not found, so the person is sent to Integrations (`next`), which says it is off.
 */
export const turnOffAccountingAction = staffAction(TURN_OFF_PERMISSION, async (ctx, key: unknown, payments: unknown, ack: unknown, drawnFor: unknown): Promise<Done & { next?: string }> => {
  const plugin = accountingPlugins().find((p) => p.key === key);
  if (!plugin || (payments !== "byHand" && payments !== "none") || (ack !== "yes" && ack !== "no")
    || (drawnFor !== "relay" && drawnFor !== "own_app" && drawnFor !== "none")) return NOT_FROM_PAGE;
  const r = await turnOffAccounting(plugin.key, { payments, acknowledged: ack === "yes", drawnFor }, { actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip });
  if (!r.ok) return { ok: false, errors: r.errors };
  revalidatePath("/", "layout");
  return { ok: true, message: `${r.name} is off.`, next: `/staff/settings/integrations?off=${payments}&was=${plugin.key}` };
});

/** Turns an installed signing service on (the signing spec, section 5), Admin only; the person is then sent to its setup to connect. */
export const turnOnSigningAction = staffAction(TURN_ON_PERMISSION, async (ctx, key: unknown): Promise<Done & { next?: string }> => {
  const plugin = signingPlugins().find((p) => p.key === key);
  if (!plugin) return NOT_FROM_PAGE;
  const r = await turnOnSigning(plugin.key, { actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip });
  if (!r.ok) return r;
  revalidatePath("/", "layout");
  return { ok: true, message: `${plugin.name} is on. Connect it next.`, next: plugin.signing.connectHref };
});

/**
 * Turns the signing service off, Admin only, from its own page's dialog. Refused, in words, while anything is half done
 * there. Once off, its page answers Not found, so the person is sent to Integrations (`next`), which says it is off.
 */
export const turnOffSigningAction = staffAction(TURN_OFF_PERMISSION, async (ctx, key: unknown): Promise<Done & { next?: string }> => {
  const plugin = signingPlugins().find((p) => p.key === key);
  if (!plugin) return NOT_FROM_PAGE;
  const r = await turnOffSigning(plugin.key, { actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip });
  // What is waiting may have changed since the page was drawn: it says so when it is opened again.
  if (!r.ok) return { ok: false, errors: r.errors };
  revalidatePath("/", "layout");
  return { ok: true, message: `${r.name} is off.`, next: `/staff/settings/integrations?was=${plugin.key}` };
});

/**
 * The same without waiting for what is half done there: `agreed`, the two counts the dialog named, so the person is
 * never taken to have agreed to losing more than it said. Anything else is refused.
 */
export const turnOffSigningAnywayAction = staffAction(TURN_OFF_PERMISSION, async (ctx, key: unknown, agreed: unknown): Promise<Done & { next?: string }> => {
  const plugin = signingPlugins().find((p) => p.key === key);
  const { unfinished, copies } = (agreed ?? {}) as { unfinished?: unknown; copies?: unknown };
  if (!plugin || !Number.isSafeInteger(unfinished) || !Number.isSafeInteger(copies)) return NOT_FROM_PAGE;
  const r = await turnOffSigningAnyway(plugin.key, { unfinished: unfinished as number, copies: copies as number }, { actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip });
  if (!r.ok) return r;
  revalidatePath("/", "layout");
  return { ok: true, message: `${r.name} is off.`, next: `/staff/settings/integrations?was=${plugin.key}` };
});

/** Turns on an installed plugin of kind "integration" (outside calendars), Admin only; the person is then sent to its page. */
export const turnOnIntegrationAction = staffAction(TURN_ON_PERMISSION, async (ctx, key: unknown): Promise<Done & { next?: string }> => {
  const plugin = integrationPlugins().find((p) => p.key === key);
  if (!plugin) return NOT_FROM_PAGE;
  const r = await turnOnIntegration(plugin.key, { actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip });
  if (!r.ok) return r;
  revalidatePath("/", "layout");
  return { ok: true, message: `${plugin.name}: on.`, next: plugin.integration.href };
});

/** Turns one off, Admin only, from its own page's dialog. Its page is then Not found, so the person is sent to Integrations (`next`), which says it is off. */
export const turnOffIntegrationAction = staffAction(TURN_OFF_PERMISSION, async (ctx, key: unknown): Promise<Done & { next?: string }> => {
  const plugin = integrationPlugins().find((p) => p.key === key);
  if (!plugin) return NOT_FROM_PAGE;
  const r = await turnOffIntegration(plugin.key, { actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip });
  if (!r.ok) return r;
  revalidatePath("/", "layout");
  return { ok: true, message: plugin.integration.offWords, next: `/staff/settings/integrations?was=${plugin.key}` };
});
