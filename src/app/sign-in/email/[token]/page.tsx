import { getClubSettings } from "@/lib/settings/club";
import { emailLinkVerdict } from "@/lib/parents/email-link";
import { clubUsesAccounts } from "@/lib/parents/connected-accounts";
import { getParentSettings } from "@/lib/parents/settings";
import { EMAIL_LINK_COPY } from "@/lib/parents/email-link-copy";
import { ClubBar } from "@/app/components/club-bar";
import { PoweredBy } from "@/app/components/powered-by";
import { EmailLinkBody } from "./email-link-form";

// The token is in the address, so it must never be sent on as a referrer: the answer's own header says so
// (next.config.ts), and this tag says the same to anything the page links to.
export const metadata = { title: EMAIL_LINK_COPY.title, referrer: "no-referrer" as const };
// Each open looks the link up again (a link is spent, or runs out, between one open and the next), and is sent no-store.
export const dynamic = "force-dynamic";

/**
 * The page the link of a staff change of a sign-in email opens (issue #192). No session: the link is the guard. Opening
 * it changes nothing, since mail scanners open links too: it asks emailLinkVerdict(), which writes nothing, and shows the
 * question, or one message that the link can't be used, the same for every reason. Only the button acts. It shows no
 * name, no address and nothing of any family; the form is given the token, already in the address, whether the link
 * may be used, and two facts of the club's, the same for every link.
 */
export default async function ConfirmEmailLinkPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const [club, verdict, accounts, settings] = await Promise.all([getClubSettings(), emailLinkVerdict(token), clubUsesAccounts(), getParentSettings()]);
  return (
    <>
      <ClubBar name={club.name} shortName={club.shortName} logo={club.logo} nav={[]} />
      <main className="wrap signin">
        <EmailLinkBody token={token} usable={verdict.ok} accounts={accounts} strict={settings.level === "strict"} />
      </main>
      <footer className="signin-foot"><PoweredBy variant="color" /></footer>
    </>
  );
}
