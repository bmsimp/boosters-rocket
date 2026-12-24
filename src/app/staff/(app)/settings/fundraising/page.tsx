import { requireStaffPage } from "@/lib/guards";
import { creditSetting } from "@/lib/fundraising/setting";
import { paymentTracking } from "@/lib/settings/payments";
import { Card } from "@/app/components/ui";
import { SettingsHeader } from "../back-to-settings";
import { FundraisingForm } from "./form";

export const metadata = { title: "Fundraising credit" };
export const dynamic = "force-dynamic";

/**
 * Whether the club gives families fundraising credit (docs/superpowers/specs/2026-12-22-fundraising-credit-design.md,
 * sections 1 and 2): Off, Equal shares, or By family with its tax warning and tick. An Admin's alone, seen and changed. It
 * can't be turned on while payments aren't tracked by hand. Who ticked the line, and when, is in the audit log alone.
 */
export default async function FundraisingSettingsPage() {
  const ctx = await requireStaffPage("Settings.Fundraising.ReadWrite");
  const [way, tracking] = await Promise.all([creditSetting(), paymentTracking()]);
  return (
    <main className="wrap single">
      <SettingsHeader effective={ctx.effective} title="Fundraising credit" lede="Put what the club raises toward families' dues." />
      <Card title="Who does the money raised count for?" titleId="way-h"><FundraisingForm initial={way} byHand={tracking.kind === "byHand"} /></Card>
    </main>
  );
}
