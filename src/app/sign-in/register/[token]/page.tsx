import { getClubSettings } from "@/lib/settings/club";
import { clubLinkWorks, registrationFull } from "@/lib/registration/link";
import { ClubBar } from "@/app/components/club-bar";
import { PoweredBy } from "@/app/components/powered-by";
import { RegisterAsk } from "./ask-form";

// The token is in the address, so it is never sent on as a referrer: the answer's own header says so too (next.config.ts).
export const metadata = { title: "Register your family", referrer: "no-referrer" as const };
export const dynamic = "force-dynamic";

/**
 * The page the club's link for new families opens (docs/superpowers/specs/2026-12-21-family-registration-design.md,
 * section 3). No session: the link is the guard. Opening it writes and counts nothing. It asks for an email address, or
 * says the link isn't working or registration is full, each the same for everyone, and shows nothing of a person or a
 * family; the form is given the token, already in the address, the club's name and which of the three to draw.
 */
export default async function RegisterPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const [club, link] = await Promise.all([getClubSettings(), clubLinkWorks(token)]);
  const state = link === null ? "off" as const : (await registrationFull(link.hash)) ? "full" as const : "open" as const;
  return (
    <>
      <ClubBar name={club.name} shortName={club.shortName} logo={club.logo} nav={[]} />
      <main className="wrap signin"><RegisterAsk token={token} club={club.name} state={state} /></main>
      <footer className="signin-foot"><PoweredBy variant="color" /></footer>
    </>
  );
}
