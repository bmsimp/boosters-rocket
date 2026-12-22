import { requireStaffPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { lendingStaysOn, partsInUse, type ComingSoonPart } from "@/lib/settings/parts";
import { Card, ConfirmDialog, Notice, StateWords } from "@/app/components/ui";
import { SettingsHeader } from "../back-to-settings";
import { SwitchButton } from "../parents/forms";
import { setPartInUseAction } from "./actions";

export const metadata = { title: "Forms, volunteering and lending" };
export const dynamic = "force-dynamic";

const PART: Record<ComingSoonPart, { title: string; noun: string; inUse: string; soon: string; soonConsequence: string }> = {
  forms: {
    title: "Forms", noun: "forms",
    inUse: "Families read and sign the season's forms on their Forms page.",
    soon: "Families' Forms page says forms are coming soon, and Seasons doesn't offer forms for new requirements.",
    soonConsequence: "Families' Forms page says forms are coming soon until you put them in use again.",
  },
  volunteering: {
    title: "Volunteering", noun: "volunteering",
    inUse: "Families find shifts and sign up on their Volunteer page.",
    soon: "Families' Volunteer page says sign-ups are coming soon, and Seasons doesn't offer volunteering for new requirements.",
    soonConsequence: "Families' Volunteer page says sign-ups are coming soon until you put volunteering in use again.",
  },
};

/**
 * Whether forms and volunteering are each in use or coming soon, and whether lending is on (src/lib/settings/parts.ts).
 * Nothing of the first two is hidden either way: while one is coming soon its tab and its staff pages stay, and its page
 * tells families it is coming. Lending off is not there at all, and it can't be turned off while a piece is lent. Seen
 * with the Club's read; changed by an Admin alone (Settings.Parts.ReadWrite), and shown to anyone else read-only with
 * the line that says who can.
 */
export default async function PartsSettingsPage() {
  const ctx = await requireStaffPage("Settings.Club.Read");
  const parts = await partsInUse();
  const canChange = can(ctx.effective, "Settings.Parts.ReadWrite");
  const staysOn = canChange && parts.lending ? await lendingStaysOn() : null;
  return (
    <main className="wrap single">
      <SettingsHeader effective={ctx.effective} title="Forms, volunteering and lending" lede="Choose which of these the club uses in the portal." />
      {(["forms", "volunteering"] as const).map((part) => {
        const p = PART[part], inUse = parts[part];
        return (
          <Card key={part} title={p.title} titleId={`part-${part}-h`}>
            <StateWords state={inUse ? "done" : "waived"} words={inUse ? "In use" : "Coming soon"} />
            <p>{inUse ? p.inUse : p.soon}</p>
            {!canChange
              ? <p className="hint">Only an Admin can change this.</p>
              : inUse
                ? <ConfirmDialog label={`Set ${p.noun} to coming soon`} cancelLabel={`Keep ${p.noun} in use`} busyLabel="Saving…"
                    consequence={p.soonConsequence} act={setPartInUseAction.bind(null, part, false)} />
                : <SwitchButton label={`Put ${p.noun} in use`} pendingLabel="Saving…" act={setPartInUseAction.bind(null, part, true)} />}
          </Card>
        );
      })}
      <Card title="Lending" titleId="part-lending-h">
        <StateWords state={parts.lending ? "done" : "waived"} words={parts.lending ? "On" : "Off"} />
        <p>{parts.lending ? "Staff keep a list of the uniforms and instruments the club lends." : `${canChange ? "Turn it on" : "An Admin can turn it on"} to keep a list of the uniforms and instruments the club lends.`}</p>
        {!canChange
          ? parts.lending && <p className="hint">Only an Admin can change this.</p>
          : staysOn ? <Notice tone="info" live="none">{staysOn}</Notice>
          : parts.lending
            ? <ConfirmDialog key="off" label="Turn off lending" cancelLabel="Keep lending on" busyLabel="Saving…"
                consequence="Lent items leaves the menu. The list is kept, and is there again if you turn lending back on." act={setPartInUseAction.bind(null, "lending", false)} />
            : <SwitchButton key="on" label="Turn on lending" pendingLabel="Saving…" act={setPartInUseAction.bind(null, "lending", true)} />}
      </Card>
    </main>
  );
}
