"use server";
// The Square store plugin's presses on Store settings and Square settings (docs/superpowers/specs/2026-11-29-store-plugin-design.md,
// section 3): an Admin's alone (Settings.Store.ReadWrite), refused while the plugin is off. Every value comes from the
// browser and is checked again here.
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { pluginAction } from "@/lib/guards";
import { beginSquareConnect, disconnectSquare, parseOwnApp, saveConnectWay, saveOwnApp, type SquareOp } from "./connection";

const P = "Settings.Store.ReadWrite" as const;
const PAGE = "/staff/settings/square";
type Done = { ok: true; message: string } | { ok: false; errors: string[] };
const NOT_FROM_PAGE: Done = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
const op = (ctx: { staffUserId: string; email: string; ip: string | null }): SquareOp => ({ actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip, permission: P, staffUserId: ctx.staffUserId });

/** One value of a field, a string of at most `max`, or null. */
function one(form: unknown, key: string, max: number): string | null {
  if (!(form instanceof FormData)) return null;
  const all = form.getAll(key);
  return all.length === 1 && typeof all[0] === "string" && all[0].length <= max ? all[0] : null;
}

/** How the portal connects to Square, and which Square. */
export const saveSquareWayAction = pluginAction("square", P, async (ctx, form: unknown): Promise<Done> => {
  const mode = one(form, "mode", 20), environment = one(form, "environment", 20);
  if ((mode !== "relay" && mode !== "own_app") || (environment !== "production" && environment !== "sandbox")) return NOT_FROM_PAGE;
  const r = await saveConnectWay(mode, environment, op(ctx));
  if (r.ok) revalidatePath("/staff/settings", "layout");
  return r;
});

/** The club's own Square app's keys. A blank secret or signature key keeps the saved one. */
export const saveSquareAppAction = pluginAction("square", P, async (ctx, form: unknown): Promise<Done> => {
  const raw = { applicationId: one(form, "applicationId", 200), applicationSecret: one(form, "applicationSecret", 300), webhookKey: one(form, "webhookKey", 300) };
  if (raw.applicationId === null || raw.applicationSecret === null || raw.webhookKey === null) return NOT_FROM_PAGE;
  const parsed = parseOwnApp(raw);
  if (!parsed.ok) return parsed;
  const r = await saveOwnApp(parsed.app, op(ctx));
  if (r.ok) revalidatePath("/staff/settings", "layout");
  return r;
});

/** Connect Square: a plain form action that always ends in a redirect, to the relay or to Square's sign-in, or back with why not. */
export const beginSquareConnectAction = pluginAction("square", P, async (ctx): Promise<void> => {
  const r = await beginSquareConnect(op(ctx));
  redirect(r.ok ? r.url : `${PAGE}?error=${r.reason}`);
});

/** Disconnect Square, behind its confirm. */
export const disconnectSquareAction = pluginAction("square", P, async (ctx): Promise<Done> => {
  const r = await disconnectSquare(op(ctx));
  if (!r.ok) return { ok: false, errors: [r.error] };
  revalidatePath("/staff/settings", "layout");
  return { ok: true, message: r.revoked ? "Square is disconnected, and Square confirmed it ended the portal's access." : "Square is disconnected here. Square didn't confirm it ended the portal's access. You can end it in your Square account, where its connected apps are listed." };
});
