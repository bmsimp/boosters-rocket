import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { asc, eq } from "drizzle-orm";

// Stripe and Square, each faked on a local server, and no real mail: the sender is replaced.
const base = vi.hoisted(() => ({ stripe: "", square: "" }));
vi.mock("@/plugins/stripe/api-base", () => ({ stripeApiBase: () => base.stripe }));
vi.mock("@/plugins/square/hosts", () => ({ squareHosts: () => ({ api: base.square, authorize: `${base.square}/oauth2/authorize` }) }));
vi.mock("@/lib/connect/address", () => ({ connectRelayUrl: () => base.square }));
const outbox = vi.hoisted(() => [] as { to: string; text: string }[]);
vi.mock("@/lib/mail/senders", () => ({ SMTP_PASSWORD_AAD: "mail:smtp-password", buildSender: async () => async (m: { to: string; text: string }) => { outbox.push(m); } }));

import { asParent, asStaff, renderPage, signedOut } from "../helpers/signed-in";
import { db } from "@/lib/db/client";
import { auditLog, duesPayment, setting, squareConnection } from "@/lib/db/schema";
import { duesOwed, duesStamp } from "@/lib/dues/my-dues";
import { sendDuesPaidMail } from "@/lib/dues/paid-mail";
import { readBackDues } from "@/lib/dues/read-back";
import { DUES_SERVICE_KEY, FEE_WORDS } from "@/lib/dues/rules";
import { storedDuesFee } from "@/lib/dues/stored";
import { PLUGINS_ON_KEY } from "@/plugins/types";
import { startDuesAction } from "@/app/(parent)/season/pay/actions";
import PayPage from "@/app/(parent)/season/pay/page";
import { saveHowFamiliesPayAction } from "@/app/staff/(app)/settings/integrations/actions";
import IntegrationsPage from "@/app/staff/(app)/settings/integrations/page";
import { connectOwnKeyAction } from "@/app/staff/(app)/store/stripe/actions";
import { accountingOff, resetDb, seedStaff, seedWorkingMail } from "../helpers/db";
import { FAMILY_A, seedSignedInParent, type SeededParent } from "../helpers/parent";
import { seedSeason } from "../helpers/season";
import { seedStoreWhere } from "../helpers/store";
import { seedRelayRegistered, seedSquareConnected, startSquareStub, type SquareStub } from "../helpers/square-stub";
import { startStripeStub, type StripeStub } from "../helpers/stripe-stub";

/**
 * Both services that take dues, side by side (docs/agents/dues.md): each is a real choice in "Can families pay online?",
 * with its own Connect step under the question, and a family reads the same lines and the same fee whichever it is.
 */
const KEY = ["sk", "live", "FAKEDuesClubKeyAbcdefghij0123456789"].join("_"), CAMP = "Band camp fee";
let stripe: StripeStub, square: SquareStub, a: SeededParent, admin: Awaited<ReturnType<typeof seedStaff>>;
beforeAll(async () => { stripe = await startStripeStub(); square = await startSquareStub(); base.stripe = stripe.base; base.square = square.base; });
afterAll(async () => { await stripe.close(); await square.close(); });

const save = (service: string, fee = "", ticked = false) => { asStaff(admin); return saveHowFamiliesPayAction({ tracking: "byHand", service, fee, ticked }); };
const page = () => { asStaff(admin); return renderPage(IntegrationsPage); };
const stored = async (key: string) => (await db.select().from(setting).where(eq(setting.key, key)))[0]?.value;
const services = async () => (await db.select().from(auditLog).where(eq(auditLog.action, "dues.service.changed")).orderBy(asc(auditLog.id))).map((r) => (r.after as { service: string }).service);

beforeEach(async () => {
  await resetDb();
  signedOut();
  stripe.reset(); square.reset(); outbox.length = 0;
  stripe.keys.set(KEY, { accountId: "acct_1ClubOwn", name: "Test club", livemode: true });
  a = await seedSignedInParent(FAMILY_A);
  admin = await seedStaff({ email: "admin@club.example", name: "Admin", admin: true });
  await seedSeason({ name: "Fall 2026", steps: [{ name: "Fees", requirements: [{ title: CAMP, kind: "payment", appliesTo: "student", owedCents: 15000 }] }] });
  await accountingOff();
  await seedWorkingMail();
});

describe("Can families pay online?", () => {
  it("offers No, Square and Stripe, each saying whether it is connected", async () => {
    const html = await page();
    for (const value of ["none", "square", "stripe"]) expect(html).toContain(`value="${value}"`);
    expect(html.split("Not connected. You connect it next.")).toHaveLength(3);
    await seedSquareConnected();
    const now = await page();
    expect(now).toContain("Connected. Families pay on Square&#x27;s own page.");
    expect(now.split("Not connected. You connect it next.")).toHaveLength(2);
    await seedStoreWhere("square");
    await db.insert(setting).values({ key: PLUGINS_ON_KEY, value: ["square"] }).onConflictDoUpdate({ target: setting.key, set: { value: ["square"] } });
    expect(await page()).toContain("Connected for the club&#x27;s store. Dues use the same account.");
  });

  it("saves Square with a fee, draws its Connect step under the question, and moves to Stripe and back with one on at a time", async () => {
    await seedRelayRegistered(square);
    expect(await save("square", "4", false)).toMatchObject({ ok: false, field: "tick" });
    expect(await save("square", "4", true)).toEqual({ ok: true, message: "Saved. Connect Square below, and families can pay their dues there." });
    expect([await stored(PLUGINS_ON_KEY), await stored(DUES_SERVICE_KEY)]).toEqual([["square"], { service: "square" }]);
    let html = await page();
    expect(html).toContain("Use the club&#x27;s Square account. A free one works.");
    expect(html).toContain("Connect Square");
    expect(html).toContain('value="$4.00"');
    expect(html).not.toContain("Use the club&#x27;s own Stripe key");
    await seedSquareConnected();
    expect(await save("square", "4")).toEqual({ ok: true, message: "Saved. Families can pay their dues on Square." });
    // The fee stays with the club, not the service.
    expect(await save("stripe", "4")).toEqual({ ok: true, message: "Saved. Connect Stripe below, and families can pay their dues there." });
    expect([await stored(PLUGINS_ON_KEY), await storedDuesFee()]).toEqual([["stripe"], 400]);
    html = await page();
    expect(html).toContain("Use the club&#x27;s own Stripe key");
    expect(html).not.toContain("Use the club&#x27;s Square account");
    expect(await save("square", "4")).toMatchObject({ ok: true });
    expect(await services()).toEqual(["square", "stripe", "square"]);
    expect(await db.select().from(squareConnection)).toHaveLength(1);
  });

  it("won't move from one to the other while a payment is under way, naming the one it is on", async () => {
    await seedSquareConnected();
    await save("square");
    await start("square");
    const r = await save("stripe");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(" ")).toContain("Square");
    expect(await stored(DUES_SERVICE_KEY)).toEqual({ service: "square" });
  });
});

/** Starts paying $50.00 of camp on this service, and answers the payment. */
async function start(service: "square" | "stripe") {
  asParent(a.identity);
  const owed = (await duesOwed(a.identity.familyId))!;
  const r = await startDuesAction([{ key: owed.find((l) => l.title === CAMP)!.key, amount: "50" }], duesStamp(service, owed, await storedDuesFee()));
  if (!r.ok) throw new Error(r.errors.join(" "));
  return (await db.select().from(duesPayment))[0]!;
}

it.each(["square", "stripe"] as const)("on %s the fee is one line by one name: before paying, on the service's page and in the email", async (service) => {
  await save(service, "4", true);
  if (service === "square") await seedSquareConnected();
  else expect((await connectOwnKeyAction(KEY)).ok).toBe(true);
  asParent(a.identity);
  const before = await renderPage(PayPage);
  expect(before).toContain(FEE_WORDS);
  expect(before).toContain("$4.00");
  const p = await start(service), ref = p.providerRef!;
  const lines = service === "square"
    ? (square.orders.get(ref)!.line_items as { name: string; base_price_money: { amount: number } }[]).map((l) => [l.name, l.base_price_money.amount])
    : [0, 1].map((i) => { const f = stripe.sessions.get(ref)!.form; return [f[`line_items[${i}][price_data][product_data][name]`], Number(f[`line_items[${i}][price_data][unit_amount]`])]; });
  expect(lines).toEqual([[`${CAMP}, for ${FAMILY_A.students[0]!.name.split(" ")[0]}`, 5000], ["Online payment fee", 400]]);
  if (service === "square") square.pay(ref, 5400); else stripe.pay(ref);
  await readBackDues();
  expect((await db.select().from(duesPayment))[0]).toMatchObject({ state: "paid", plugin: service, takenCents: 5400 });
  expect(await sendDuesPaidMail()).toMatchObject({ sent: 1 });
  expect(outbox.map((m) => m.to)).toEqual([a.identity.email]);
  for (const words of ["Online payment fee: $4.00", "Total paid: $54.00"]) expect(outbox[0]!.text).toContain(words);
});
