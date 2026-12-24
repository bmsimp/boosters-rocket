// Staff only: how families pay while no accounting system is on (docs/superpowers/specs/2026-12-21-online-dues-payment-design.md,
// sections 3 and 4): whether payments are tracked, `dues.service` and the online fee. The service and the fee are
// written here alone, `plugins.on` beside the service. Whatever changes any of them holds `plugins.on` first, which a
// start of a payment reads under (startDuesPayment()), so the two are taken in turn (STAFF_ONLY_IMPORTS in
// tests/integration/page-guards.test.ts).
import "server-only";
import { eq } from "drizzle-orm";
import { writeAudit, type Actor } from "@/lib/audit/log";
import { db, type Tx } from "@/lib/db/client";
import { setting } from "@/lib/db/schema";
import { formatMoney } from "@/lib/cents";
import { paymentTracking, savePaymentsIn } from "@/lib/settings/payments";
import { storedWhere } from "@/lib/store/where";
import { installedPlugin } from "@/plugins/index";
import { PLUGINS_ON_KEY, type Plugin } from "@/plugins/types";
import { DUES_FEE_KEY, DUES_SERVICE_KEY, MAX_FEE_CENTS, typedFee } from "./rules";
import { duesTakenOn } from "./service";
import { storedDuesFee, storedDuesService } from "./stored";
import { duesUnderWay, holdNewDues, underWayWords } from "./under-way";

type Refused = { ok: false; errors: string[] };
type Done = { ok: true; message: string } | Refused;
type Op = { actor: Actor; ip: string | null; permission: string };

const refuse = (words: string): Refused => ({ ok: false, errors: [words] });
const NOT_FROM_PAGE = refuse("That didn't go through. Reload the page and try again.");
const NO_SUCH_SERVICE = refuse("Families can't pay their dues on that service.");
const store = (tx: Tx, key: string, value: unknown) =>
  tx.insert(setting).values({ key, value }).onConflictDoUpdate({ target: setting.key, set: { value, updatedAt: new Date() } });

/** The installed store plugin of this key that fills both dues slots; null for "none"; undefined for anything else. */
function chosenPlugin(service: string): Plugin | null | undefined {
  if (service === "none") return null;
  const p = installedPlugin(service);
  return p?.kind === "store" && p.slots["dues.checkout"] && p.slots["dues.payments"] ? p : undefined;
}

/** Why nothing about who takes dues may change now, in words: only the payment's own service can say how one under way ends. */
const heldBack = async (tx: Tx, before: string): Promise<Refused | null> => {
  const words = underWayWords(await duesUnderWay(null, tx), installedPlugin(before)?.name ?? "the service used now", "You can change this");
  return words ? refuse(words) : null;
};

/** Writes the service with its audit row, once holdNewDues() is held; answers whether it changed, or why it can't. */
async function changeService(tx: Tx, service: string, plugin: Plugin | null, op: Op): Promise<{ ok: true; changed: boolean } | Refused> {
  const before = await storedDuesService(tx);
  if (before === service) return { ok: true, changed: false };
  const refused = await heldBack(tx, before);
  if (refused) return refused;
  const [row] = await tx.select({ value: setting.value }).from(setting).where(eq(setting.key, PLUGINS_ON_KEY));
  const where = await storedWhere(tx);
  const on = (Array.isArray(row?.value) ? (row.value as unknown[]) : []).filter((k): k is string => typeof k === "string" && (k !== before || k === where));
  if (plugin && !on.includes(plugin.key)) on.push(plugin.key);
  await store(tx, PLUGINS_ON_KEY, on);
  await store(tx, DUES_SERVICE_KEY, { service });
  await writeAudit({ actor: op.actor, action: "dues.service.changed", permission: op.permission, targetType: "setting", targetId: DUES_SERVICE_KEY, before: { service: before }, after: { service }, ip: op.ip }, tx);
  return { ok: true, changed: true };
}

/**
 * Chooses the service: "none", or the key of an installed store plugin that fills both dues slots, which is turned on
 * beside whatever else is on. The service chosen before stays on while the club's store is there. Refused, changing
 * nothing, while any payment is open or clearing: only its own service can say how it ends.
 */
export async function setDuesService(service: string, op: Op): Promise<Done> {
  const plugin = chosenPlugin(service);
  if (plugin === undefined) return NO_SUCH_SERVICE;
  return db.transaction(async (tx) => {
    await holdNewDues(tx);
    const r = await changeService(tx, service, plugin, op);
    if (!r.ok) return r;
    return { ok: true as const, message: !r.changed ? "Nothing changed." : plugin ? `Families can pay their dues on ${plugin.name}.` : "Families can't pay their dues online." };
  });
}

/** What Integrations saves at once. `service`, `fee` and `ticked` count only while payments are tracked by hand, the last two only with a service. */
export type HowFamiliesPay = { tracking: "byHand" | "none"; service: string; fee: string; ticked: boolean };
/** `field`: the refusal is about the fee as typed, or about its tick. */
export type HowSaved = { ok: true; message: string } | (Refused & { field?: "fee" | "tick" });

/**
 * Saves how families pay, in one transaction with an audit row for each part that changed: every part, or on a refusal
 * none. Not tracking payments leaves the service and the fee as they are, unseen, and choosing No leaves the fee; both
 * are there again when they are asked for. A fee set or changed needs its tick, and one a family has already started
 * paying is kept by that payment.
 */
export async function saveHowFamiliesPay(o: HowFamiliesPay, op: Op): Promise<HowSaved> {
  const byHand = o.tracking === "byHand", plugin = byHand ? chosenPlugin(o.service) : null;
  if (plugin === undefined) return NO_SUCH_SERVICE;
  const fee = plugin ? typedFee(o.fee) : null;
  if (plugin && fee === null) return { ...refuse(`Enter a fee of ${formatMoney(MAX_FEE_CENTS)} or less, such as 4.00, or leave it empty.`), field: "fee" };
  const r = await db.transaction(async (tx): Promise<Refused & { field?: "tick" } | null> => {
    await holdNewDues(tx);
    // Books that are on meet payments, and the question isn't there: one turned on since the page was opened.
    if ((await paymentTracking(tx)).kind === "books") return NOT_FROM_PAGE;
    if (!byHand) {
      // Untracked, the payment's own page is Not found: the parent would come back from the service to nothing.
      const refused = await heldBack(tx, await storedDuesService(tx));
      if (refused) return refused;
    }
    const feeBefore = await storedDuesFee(tx), feeChanges = fee !== null && fee !== feeBefore;
    if (feeChanges && fee > 0 && !o.ticked) return { ...refuse("Tick the box before you charge a fee."), field: "tick" };
    // The service first: its refusal is the last there can be, so nothing is written before it.
    const service = byHand ? await changeService(tx, o.service, plugin, op) : null;
    if (service && !service.ok) return service;
    await savePaymentsIn(tx, byHand, op);
    if (feeChanges) {
      await store(tx, DUES_FEE_KEY, { cents: fee });
      await writeAudit({ actor: op.actor, action: "dues.fee.changed", permission: op.permission, targetType: "setting", targetId: DUES_FEE_KEY, before: { cents: feeBefore }, after: { cents: fee, ticked: o.ticked }, ip: op.ip }, tx);
    }
    return null;
  });
  if (r) return r;
  if (!byHand) return { ok: true, message: "Saved. Payment requirements are hidden from parents and count toward no step." };
  if (!plugin) return { ok: true, message: "Saved. Staff mark payments paid on each payment's progress page." };
  return { ok: true, message: (await duesTakenOn())?.key === plugin.key ? `Saved. Families can pay their dues on ${plugin.name}.` : `Saved. Connect ${plugin.name} below, and families can pay their dues there.` };
}
