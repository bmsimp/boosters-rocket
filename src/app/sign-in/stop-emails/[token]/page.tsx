import { getClubSettings } from "@/lib/settings/club";
import { stopLinkWorks } from "@/lib/parents/message-emails";
import { MESSAGE_EMAILS_COPY } from "@/lib/parents/message-emails-copy";
import { ClubBar } from "@/app/components/club-bar";
import { PoweredBy } from "@/app/components/powered-by";
import { StopEmailsBody } from "./stop-emails-form";

// The token is in the address, so it is never sent on as a referrer: the answer's own header says so (next.config.ts),
// and this tag says the same to anything the page links to.
export const metadata = { title: MESSAGE_EMAILS_COPY.title, referrer: "no-referrer" as const };
export const dynamic = "force-dynamic";

/**
 * The page Stop these emails opens, from the end of a club message's email. No session: the link is the guard. Opening it
 * changes nothing, since mail scanners open links too; only the button acts. It names nobody, and one message covers
 * every link that can't be used. The form is given the token, already in the address, and whether it may be used.
 */
export default async function StopEmailsPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const club = await getClubSettings();
  return (
    <>
      <ClubBar name={club.name} shortName={club.shortName} logo={club.logo} nav={[]} />
      <main className="wrap signin">
        <StopEmailsBody token={token} usable={stopLinkWorks(token)} />
      </main>
      <footer className="signin-foot"><PoweredBy variant="color" /></footer>
    </>
  );
}
