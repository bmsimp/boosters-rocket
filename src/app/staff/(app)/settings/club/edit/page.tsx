import { requireStaffPage } from "@/lib/guards";
import { getClubSettings, timeZoneChoices } from "@/lib/settings/club";
import { ClubForm } from "@/app/components/club-settings/club-form";
import { PageAnswer } from "@/app/components/page-answer";
import { Card } from "@/app/components/ui";
import { saveClubAction } from "../actions";
import { LogoForm } from "./logo-form";

export const metadata = { title: "Change club settings" };
export const dynamic = "force-dynamic";

export default async function ClubEditPage() {
  await requireStaffPage("Settings.Club.ReadWrite");
  const club = await getClubSettings();
  return (
    <main className="wrap single">
      <PageAnswer head={<>
        <p className="back-to-settings"><a href="/staff/settings/club">Back to club settings</a></p>
        <h1 className="page-title">Change club settings</h1>
      </>}>
        <Card title="Name, color and time zone" titleId="club-h">
          <ClubForm withTreasurer submit="Save" save={saveClubAction} timeZones={timeZoneChoices(club.timeZone)} logo={club.logo}
            initial={{ name: club.name, shortName: club.shortName, color: club.color, treasurerEmail: club.treasurerEmail ?? "", timeZone: club.timeZone }} />
        </Card>
        <Card title="Logo" titleId="logo-h">
          <LogoForm name={club.name} shortName={club.shortName} logo={club.logo} />
        </Card>
      </PageAnswer>
    </main>
  );
}
