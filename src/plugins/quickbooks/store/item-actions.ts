"use server";
import { revalidatePath } from "next/cache";
import { pluginAction } from "@/lib/guards";
import { isUuid } from "@/lib/seasons/ids";
import { askItemCreate } from "@/plugins/quickbooks/store/item-create";

// Create an item in QuickBooks (docs/superpowers/specs/2026-11-29-store-plugin-design.md, section 9.4), for staff who
// manage store items (Store.Items.ReadWrite, the owner's words), refused while QuickBooks is off. Every field comes
// from the browser and is checked here for its type and size, and again in askItemCreate() for what it means.
const P = "Store.Items.ReadWrite" as const;
type Done = { ok: true; message: string; status?: "waiting" | "attention" } | { ok: false; errors: string[] };
const NOT_FROM_PAGE: Done = { ok: false, errors: ["That didn't go through. Reload the page and try again."] };
const KEYS = ["name", "price", "description", "incomeAccount", "tax", "kind", "onHand"] as const;
const LIMITS: Record<(typeof KEYS)[number], number> = { name: 400, price: 20, description: 8000, incomeAccount: 20, tax: 10, kind: 10, onHand: 10 };

/** Makes a new QuickBooks item for the store, hidden until it is shown; `fromItemId`, an item from before it is to replace. */
export const createStoreItemAction = pluginAction("quickbooks", P, async (ctx, fromItemId: unknown, input: unknown): Promise<Done> => {
  if (fromItemId !== null && !isUuid(fromItemId)) return NOT_FROM_PAGE;
  if (typeof input !== "object" || input === null || Array.isArray(input)) return NOT_FROM_PAGE;
  const v = input as Record<string, unknown>;
  if (!Object.keys(v).every((k) => (KEYS as readonly string[]).includes(k))) return NOT_FROM_PAGE;
  if (!KEYS.every((k) => typeof v[k] === "string" && (v[k] as string).length <= LIMITS[k])) return NOT_FROM_PAGE;
  const s = v as Record<(typeof KEYS)[number], string>;
  const r = await askItemCreate({ name: s.name, price: s.price, description: s.description, incomeAccount: s.incomeAccount, tax: s.tax, kind: s.kind, onHand: s.onHand,
    fromItemId: fromItemId as string | null }, { actor: { door: "staff", id: ctx.staffUserId, label: ctx.email }, ip: ctx.ip, permission: P, staffUserId: ctx.staffUserId });
  if (r.ok) revalidatePath("/staff/store/items");
  return r;
});
