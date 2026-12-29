import type { ReactNode } from "react";
import { requireStaffPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { storedDuesFee, storedDuesService } from "@/lib/dues/stored";
import { accountingOn, accountingPlugins, duesPlugins, installedPlugin, integrationPlugins, pluginsOn, settingsOff, signingPlugins, signingProvider, storeProvider } from "@/plugins";
import { Badge, CalendarDate, Card, List, ListRow, Notice, StatusDot } from "@/app/components/ui";
import { SettingsHeader } from "../back-to-settings";
import { integrationItems, type IntegrationKey } from "../sections";
import { integrationRows, type IntegrationRow } from "../statuses";
import { IntegrationLogo } from "../integration-logo";
import { serviceUse } from "@/lib/dues/service-use";
import { paymentsByHand } from "@/lib/settings/payments";
import { PaymentsChoice } from "./payments-choice";
import { saveHowFamiliesPayAction, turnOnAccountingAction, turnOnIntegrationAction, turnOnSigningAction } from "./actions";
import { TurnOnButton } from "./turn-on";

export const metadata = { title: "Integrations" };
export const dynamic = "force-dynamic";

const CALENDARS_LEDE = "Public calendars families see beside the club's events.";

/** The kinds of system, in the page's order, each with what it is for and its one rule. */
const KINDS: { items: readonly (IntegrationKey | string)[]; id: string; title: string; lede: string; rule?: string }[] = [
  // In words that fit any accounting system (the spec's decision 3; mock, screen 2a): the row under it names the one on.
  { items: accountingPlugins().flatMap((p) => p.settings ?? []), id: "accounting", title: "Accounting", lede: "Where the club's books are. The portal reads each family's invoices from them and sends only the changes staff ask for.",
    rule: "One accounting system is on at a time, with one company in it." },
  { items: signingPlugins().flatMap((p) => p.settings ?? []), id: "forms", title: "Signing", lede: "Families can sign forms in the portal with nothing to set up.", rule: "One signing service is on at a time." },
  { items: ["mail"], id: "mail", title: "Outgoing mail", lede: "How sign-in codes, password links, welcome emails and reminders reach parents.", rule: "One way of sending is used at a time." },
  { items: ["sign-in"], id: "staff-sign-in", title: "Staff sign-in", lede: "How board members and directors sign in.",
    rule: "Staff can sign in with any that are on." },
  { items: ["parent-google", "parent-microsoft"], id: "parent-sign-in", title: "Parent sign-in", lede: "Other ways parents can sign in, beside the portal's own passwords and passkeys.",
    rule: "Use either, both or neither. Each needs an app of its own, not the staff one." },
  { items: ["square"], id: "store", title: "Store", lede: "Where the club's store is: its items, sizes and stock, and the page families pay on.",
    rule: "One store is used at a time, chosen on Store settings." },
  { items: integrationPlugins().flatMap((p) => p.settings ?? []), id: "calendars", title: "Calendars", lede: CALENDARS_LEDE },
  { items: ["connect"], id: "connect", title: "Boosters Rocket Connect", lede: "Lets QuickBooks and Square connect through Boosters Rocket's shared apps, so the club needs no app of its own.",
    rule: "One registration for this portal, whatever it connects." },
];

/** The Store kind while its service takes only the club's dues: no store is there to speak of. */
const DUES_KIND = { title: "Online dues", lede: "Where families pay their dues online." };

/** A row's status: its words, or for a credential with a date, the date drawn for the reader ("Certificate expires Dec 2"). */
function RowStatus({ row }: { row: IntegrationRow }): ReactNode {
  if (row.expires) {
    return <span className={`status-dot tone-${row.status.tone}`}><span className="dot" aria-hidden="true" />{row.expires.what} <CalendarDate iso={row.expires.iso} /></span>;
  }
  return <StatusDot tone={row.status.tone} words={row.status.words} />;
}

/**
 * The systems the portal talks to, by kind, each kind with its one rule and a row for each system the person may see:
 * its mark, its name, what the portal does with it, its status, and the way to its own page. Its guard is its own
 * permission, Admin only like every integration's (stage 5's slice P8), which also turns an accounting system on and
 * holds the payments choice. A plugin that is off has no row of its own (slice P3: its pages answer Not found); with no
 * accounting system on, the Accounting kind offers each installed one to turn on instead, and the Signing kind the same. It shows no family's data, so
 * opening it is not audited.
 */
/**
 * Said once an accounting system was turned off (stage 5's slice P9): its page is gone, so its answer is drawn here, in
 * fixed words with the installed plugin's own name (`was`, its key) and the payments choice made (`off`). Nothing typed
 * into the address is shown.
 */
function turnedOffWords(was: unknown, off: unknown): string | null {
  const p = typeof was === "string" ? installedPlugin(was) : null;
  if (!p || p.kind !== "accounting" || (off !== "byHand" && off !== "none")) return null;
  return off === "byHand"
    ? `${p.name} is off. Families ${p.nouns?.books ?? "your books"} showed as paid are marked paid, and staff mark the rest by hand.`
    : `${p.name} is off. Payment requirements are hidden from parents.`;
}

/** The same once a signing service was turned off (the signing spec, section 5). */
function signingOffWords(was: unknown): string | null {
  const p = typeof was === "string" ? installedPlugin(was) : null;
  return p?.kind === "signing" ? `${p.name} is off. Families can still sign forms in the portal.` : null;
}

/** The same once a plugin such as outside calendars was turned off: its own words, and nothing while it is on again. */
function integrationOffWords(was: unknown, on: readonly string[]): string | null {
  const p = integrationPlugins().find((x) => x.key === was);
  return p && !on.includes(p.key) ? p.integration.offWords : null;
}

/** The Calendars kind while outside calendars are off: one row, to turn them on (the mock's screen 4). */
function CalendarOffers(): ReactNode {
  return (
    <section className="integration-kind" aria-labelledby="kind-calendars-h" data-kind="calendars">
      <h2 id="kind-calendars-h">Calendars</h2>
      <p className="kind-lede">{CALENDARS_LEDE}</p>
      <List label="Calendars">
        {integrationPlugins().map((p) => (
          <ListRow key={p.key} data-turn-on={p.key} logo={<IntegrationLogo of={p.key as "outside-calendars"} />} title={p.name} meta={p.integration.turnOnHint}
            action={<TurnOnButton name={p.integration.inWords} act={turnOnIntegrationAction.bind(null, p.key)} />} />
        ))}
      </List>
    </section>
  );
}

/** The Signing kind while no service is on: the portal signs by itself, and each installed service can be turned on. */
function SigningOffers(): ReactNode {
  return (
    <section className="integration-kind" aria-labelledby="kind-forms-h" data-kind="forms">
      <h2 id="kind-forms-h">Signing</h2>
      <p className="kind-lede">Families can sign forms in the portal with nothing to set up. <span className="kind-rule">If a form needs its own PDF, turn on one signing service.</span></p>
      <List label="Signing services">
        {signingPlugins().map((p) => (
          <ListRow key={p.key} data-turn-on={p.key} logo={<IntegrationLogo of={p.key as "documenso"} />} title={p.name} meta={p.signing.turnOnHint}
            action={<TurnOnButton name={p.name} act={turnOnSigningAction.bind(null, p.key)} />} />
        ))}
      </List>
    </section>
  );
}

/**
 * How families pay (the online dues spec, section 3): the question with each installed service that takes dues, saying
 * whether it is connected, and under it the Connect step of the one saved, as Store settings draws a store's. A service
 * chosen before that this release doesn't have reads as No.
 */
async function HowFamiliesPay({ tracking, canConnect }: { tracking: "byHand" | "none"; canConnect: boolean }): Promise<ReactNode> {
  const [stored, feeCents, store] = await Promise.all([storedDuesService(), storedDuesFee(), storeProvider()]);
  const services = await Promise.all(duesPlugins().map(async (p) => {
    const connected = (await p.slots["store.connect"]?.status())?.connected ?? true;
    return { value: p.key, label: p.name, hint: !connected ? "Not connected. You connect it next."
      : store?.key === p.key ? "Connected for the club's store. Dues use the same account." : `Connected. Families pay on ${p.name}'s own page.` };
  }));
  const chosen = duesPlugins().find((p) => p.key === stored), service = chosen?.key ?? "none";
  const step = tracking === "byHand" ? await chosen?.slots["store.connect"]?.step({ canChange: canConnect }) : null;
  return (
    <>
      <PaymentsChoice chosen={{ tracking, service, feeCents }} services={services} save={saveHowFamiliesPayAction} />
      {chosen && step && <Card title={chosen.name} titleId="dues-step-h">{step}</Card>}
    </>
  );
}

export default async function IntegrationsPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> } = {}) {
  const ctx = await requireStaffPage("Settings.Integrations.ReadWrite");
  const asked = await searchParams;
  const turnedOff = turnedOffWords(asked?.was, asked?.off);
  const signingOn = (await signingProvider()) !== null, signingOff = signingOn ? null : signingOffWords(asked?.was);
  const on = (await pluginsOn()).map((p) => p.key), integrationOff = integrationOffWords(asked?.was, on);
  const rows = await integrationRows(integrationItems(ctx.effective, await settingsOff()));
  const duesOnly = on.includes("square") && (await serviceUse("square")) === "dues";
  // With no accounting system on, the payments choice (stage 5's slice P5b; the spec's section 2a, mock screen 2b).
  const payments = (await accountingOn()) ? null : (await paymentsByHand()) ? "byHand" as const : "none" as const;
  return (
    <main className="wrap single integrations-page">
      <SettingsHeader effective={ctx.effective} title="Integrations" lede="The accounting system, forms service, mail service and sign-in providers the portal works with. Open one to set it up, change it or check it." />
      {payments && turnedOff && <Notice tone="done">{turnedOff}</Notice>}
      {signingOff && <Notice tone="done">{signingOff}</Notice>}
      {integrationOff && <Notice tone="done">{integrationOff}</Notice>}
      {payments && (
        // No accounting system is on: its kind holds how families pay (mock, screen 2b; the online dues mock, screen 4), first, where the Accounting kind is when one is on.
        <section className="integration-kind" aria-labelledby="kind-accounting-h" data-kind="accounting">
          <h2 id="kind-accounting-h">Accounting</h2>
          <p className="kind-lede">No accounting system is connected. Families, students, forms and volunteering work on their own. <span className="kind-rule">Turn one on to show families what they owe.</span></p>
          {/* Each installed accounting system, to turn on and then connect (the spec's section 5; turning one off is P9's). */}
          <List label="Accounting systems">
            {accountingPlugins().map((p) => (
              <ListRow key={p.key} data-turn-on={p.key} logo={<IntegrationLogo of={p.offer.logo} />} title={p.name}
                meta={p.offer.turnOnHint}
                action={<TurnOnButton name={p.name} act={turnOnAccountingAction.bind(null, p.key)} />} />
            ))}
          </List>
          <HowFamiliesPay tracking={payments} canConnect={can(ctx.effective, "Settings.Store.ReadWrite")} />
        </section>
      )}
      {KINDS.map((kind) => {
        const k = kind.id === "store" && duesOnly ? { ...kind, rule: undefined, ...DUES_KIND } : kind;
        if (k.id === "forms" && !signingOn) return <SigningOffers key={k.id} />;
        if (k.id === "calendars" && !on.includes("outside-calendars")) return <CalendarOffers key={k.id} />;
        const mine = rows.filter((r) => k.items.includes(r.item));
        if (mine.length === 0) return null;
        return (
          <section key={k.id} className="integration-kind" aria-labelledby={`kind-${k.id}-h`} data-kind={k.id}>
            <h2 id={`kind-${k.id}-h`}>{k.title}</h2>
            <p className="kind-lede">{k.lede}{k.rule && <> <span className="kind-rule">{k.rule}</span></>}</p>
            <List label={k.title}>
              {mine.map((r) => (
                <ListRow key={r.key} href={r.href} logo={<IntegrationLogo of={r.logo ?? r.key} />} data-integration={r.key}
                  title={<>{r.name}{r.badge && <Badge>{r.badge}</Badge>}</>} meta={r.does} trail={<RowStatus row={r} />} />
              ))}
            </List>
          </section>
        );
      })}
    </main>
  );
}
