import { getClubSettings } from "@/lib/settings/club";
import { askedAddress } from "@/lib/registration/send";
import { ClubBar } from "@/app/components/club-bar";
import { PoweredBy } from "@/app/components/powered-by";
import { RegisterFamily } from "./family-form";

// The token is in the address, so it is never sent on as a referrer: the answer's own header says so too (next.config.ts).
export const metadata = { title: "Register your family", referrer: "no-referrer" as const };
export const dynamic = "force-dynamic";

/**
 * The page a new family's emailed link opens (docs/superpowers/specs/2026-12-21-family-registration-design.md, section
 * 3). No session: the link is the guard. Opening it writes nothing, since mail scanners open links too; only Send to the
 * club acts. It shows the one address the link itself was mailed to, so the family sees what they confirmed, and nothing
 * the portal holds of anyone; a link that is used, too old or unknown gives one message.
 */
export default async function RegisterFamilyPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const [club, asked] = await Promise.all([getClubSettings(), askedAddress(token)]);
  return (
    <>
      <ClubBar name={club.name} shortName={club.shortName} logo={club.logo} nav={[]} />
      <main className="wrap signin"><RegisterFamily token={token} email={asked?.email ?? null} /></main>
      <footer className="signin-foot"><PoweredBy variant="color" /></footer>
    </>
  );
}
