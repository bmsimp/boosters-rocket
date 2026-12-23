import { getClubSettings } from "@/lib/settings/club";
import { hashStaffLink, isStaffLinkToken, staffLinkVerdict } from "@/lib/staff/signin/links";
import { STAFF_SIGNIN_COPY as COPY } from "@/lib/staff/signin/copy";
import { ClubBar } from "@/app/components/club-bar";
import { PoweredBy } from "@/app/components/powered-by";
import { StaffSetUp } from "./set-up-form";

// The token is in the address, so it must never be sent on as a referrer: the answer's own header says so too (next.config.ts).
export const metadata = { title: COPY.setUpTitle, referrer: "no-referrer" as const };
// Each open looks the link up again, and is sent no-store.
export const dynamic = "force-dynamic";

/**
 * The page a staff set-up link opens (the staff sign-in spec, section 2). No session: the link is the guard. Opening it
 * changes nothing, since mail scanners open links too: it asks staffLinkVerdict(), which writes nothing, and shows the
 * two ways to set up, or one message that the link can't be used, the same for every reason. It names nobody. The form
 * is given the token, already in the address, and its hash, which stands for the link to the passkey library.
 */
export default async function StaffSetUpPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const link = isStaffLinkToken(token) ? hashStaffLink(token) : null;
  const [club, verdict] = await Promise.all([getClubSettings(), staffLinkVerdict(link)]);
  return (
    <>
      <ClubBar name={club.name} shortName={club.shortName} logo={club.logo} nav={[]} />
      <main className="wrap signin">
        <StaffSetUp token={token} link={verdict.ok ? link : null} />
      </main>
      <footer className="signin-foot"><PoweredBy variant="color" /></footer>
    </>
  );
}
