import { notFound } from "next/navigation";
import { requireStaffPage } from "@/lib/guards";
import { registrationShown } from "@/lib/registration/link-settings";
import { getClubSettings } from "@/lib/settings/club";
import { CalendarDate, PageHeader } from "@/app/components/ui";
import { QrCode } from "@/app/staff/(app)/volunteer/qr-code";
import { PrintCode } from "./print-code";

export const metadata = { title: "Registration QR code" };
export const dynamic = "force-dynamic";

/** The club's link for new families as a QR code to print, drawn on the server. Not found while registration is off. */
export default async function RegistrationCodePage() {
  await requireStaffPage("Settings.Parents.ReadWrite");
  const [r, club] = await Promise.all([registrationShown(), getClubSettings()]);
  if (!r.on || r.address === null) notFound();
  return (
    <main className="wrap single register-sheet">
      <PageHeader title={`New to ${club.name}?`} back={{ href: "/staff/settings/new-families", label: "Back to New families" }} actions={<PrintCode />}
        lede="Scan this with your phone's camera to register your family." />
      <div className="checkin-sheet"><section className="box" aria-label="The code">
        <QrCode text={r.address} label="Registration code for new families" />
        <p className="checkin-address">Or open: {r.address}</p>
        <p>It works until <CalendarDate iso={r.until} />.</p>
      </section></div>
    </main>
  );
}
