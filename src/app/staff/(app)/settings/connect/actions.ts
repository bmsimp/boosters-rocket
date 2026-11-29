"use server";
import { revalidatePath } from "next/cache";
import { staffAction, type StaffCtx } from "@/lib/guards";
import { checkRegistration, makeRelayKey, parsePortalId, savePortalId } from "@/lib/connect/registration";
import type { RelayCheck } from "@/lib/connect/relay";

/**
 * Settings, Boosters Rocket Connect: the portal's one registration with the relay, the same three presses as QuickBooks'
 * setup step 1 (../quickbooks/actions.ts), under the Integrations page's permission, Admin only, since the item is one
 * of its rows. Every argument is read as the browser sent it: one field each, or none.
 */
const P = "Settings.Integrations.ReadWrite" as const;
type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const NOT_FROM_PAGE = { ok: false as const, errors: ["That didn't go through. Reload the page and try again."] };
const op = (ctx: StaffCtx) => ({ actor: { door: "staff" as const, id: ctx.staffUserId, label: ctx.email }, staffUserId: ctx.staffUserId, ip: ctx.ip, permission: P });

/** "Make this portal's key", or with `replace` = "yes", "Replace this portal's key" (makeRelayKey()). No other field. */
export const makeConnectKeyAction = staffAction(P, async (ctx, form: unknown): Promise<Done> => {
  if (!(form instanceof FormData)) return NOT_FROM_PAGE;
  const asked = form.getAll("replace");
  if ([...form.keys()].some((k) => k !== "replace") || asked.length > 1 || (asked.length === 1 && asked[0] !== "yes")) return NOT_FROM_PAGE;
  const r = await makeRelayKey(op(ctx), asked.length === 1);
  revalidatePath("/staff", "layout");
  return r;
});

export type PortalIdSaved = { ok: true; message: string; check: RelayCheck | null } | { ok: false; errors: string[] };

/**
 * Saves the portal id Boosters Rocket sent back, then, after the save's transaction, asks the relay whether it knows the
 * portal by it (checkRegistration()). The id stays saved whatever the check answers.
 */
export const saveConnectPortalIdAction = staffAction(P, async (ctx, form: unknown): Promise<PortalIdSaved> => {
  if (!(form instanceof FormData)) return NOT_FROM_PAGE;
  const all = form.getAll("portalId");
  if ([...form.keys()].some((k) => k !== "portalId") || all.length !== 1 || typeof all[0] !== "string" || all[0].length > 200) return NOT_FROM_PAGE;
  const parsed = parsePortalId(all[0]);
  if (!parsed.ok) return parsed;
  const r = await savePortalId(parsed.portalId, op(ctx));
  if (!r.ok) return r;
  revalidatePath("/staff", "layout");
  return { ...r, check: await checkRegistration() };
});

/** "Check the registration", "Check again": the relay's answer for the saved id and key. Writes nothing but the relay's mark, so no audit row. */
export const checkConnectAction = staffAction(P, async (): Promise<{ ok: true; check: RelayCheck | null }> => {
  return { ok: true, check: await checkRegistration() };
});
